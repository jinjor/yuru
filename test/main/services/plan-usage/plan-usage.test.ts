import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";

import { Agents } from "../../../../src/main/services/agents/index.ts";
import { resolveCommandPaths } from "../../../../src/main/infra/command-paths.ts";
import { Errors } from "../../../../src/main/services/errors/errors.ts";
import { PlanUsage } from "../../../../src/main/services/plan-usage/plan-usage.ts";
import type { PlanUsage as AgentPlanUsage } from "../../../../src/main/services/agents/agent.ts";
import { SESSION_PROVIDER_IDS, type SessionProvider } from "../../../../src/shared/arg-names.ts";
import type { ProviderPlanUsage } from "../../../../src/shared/plan-usage.ts";

// CLI をログインシェルで探すことと、各 CLI に利用状況を聞くことは偽物にする。本物は子プロセスを
// 起動し、結果はこのマシンに何が入っていて、どこにログインしているかで変わる。
vi.mock("../../../../src/main/infra/command-paths.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveCommandPaths: vi.fn(),
}));

const agents = new Agents();

// providers の CLI だけが、ログインシェルで見つかる。
function installOnly(...providers: SessionProvider[]) {
  const installed = providers.map((provider) => agents.get(provider).command);
  vi.mocked(resolveCommandPaths).mockImplementation(async (commands) => ({
    found: new Map(
      commands
        .filter((command) => installed.includes(command))
        .map((command) => [command, { path: `/bin/${command}`, pathEnv: "/bin:/usr/bin" }]),
    ),
    error: null,
  }));
}

// 各 CLI に利用状況を聞くと、load(provider) の結果が返る。
function answerPlanUsage(load: (provider: SessionProvider) => Promise<AgentPlanUsage>) {
  for (const agent of agents.list()) {
    vi.spyOn(agent, "loadPlanUsage").mockImplementation(() => load(agent.id));
  }
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

let errors: Errors;

function createMonitor() {
  const pushed: ProviderPlanUsage[][] = [];
  const planUsage = new PlanUsage(
    { planUsageChanged: (usages) => pushed.push(usages) },
    { errors, agents },
  );
  return { planUsage, pushed };
}

beforeEach(() => {
  errors = new Errors({ noticesChanged: () => {} });
  installOnly(...SESSION_PROVIDER_IDS);
  answerPlanUsage(async () => ({ state: "ok", fiveHour: null, weekly: null }));
});

test("見つからなかった provider は結果に現れない", async () => {
  installOnly("claude");
  const { planUsage, pushed } = createMonitor();
  planUsage.start();
  planUsage.stop();
  await flush();

  assert.equal(pushed.length, 1);
  assert.deepEqual(
    pushed[0].map((usage) => usage.provider),
    ["claude"],
  );
});

test("未ログインとプラン外はエラーにせずそのまま状態として返す", async () => {
  installOnly("claude", "codex", "devin");
  const usages: Partial<Record<SessionProvider, AgentPlanUsage>> = {
    claude: { state: "logged-out" },
    codex: { state: "no-plan-limits" },
    devin: { state: "ok", fiveHour: { usedPercent: 50, resetsAt: 1000 }, weekly: null },
  };
  answerPlanUsage(async (provider) => usages[provider] ?? { state: "unavailable" });
  const { planUsage, pushed } = createMonitor();
  planUsage.start();
  planUsage.stop();
  await flush();

  assert.deepEqual(
    pushed[0].map((usage) => [usage.provider, usage.state]),
    [
      ["claude", "logged-out"],
      ["codex", "no-plan-limits"],
      ["devin", "ok"],
    ],
  );
  assert.equal(errors.listErrorNotices().length, 0);
});

test("想定外の失敗は failed として返し error center に記録する", async () => {
  answerPlanUsage(async (provider) => {
    if (provider === "codex") {
      throw new Error("app-server exploded");
    }
    return { state: "ok", fiveHour: null, weekly: null };
  });
  const { planUsage, pushed } = createMonitor();
  planUsage.start();
  planUsage.stop();
  await flush();

  const codex = pushed[0].find((usage) => usage.provider === "codex");
  assert.equal(codex?.state, "failed");
  const notices = errors.listErrorNotices();
  assert.equal(notices.length, 1);
  assert.match(notices[0].detail ?? notices[0].message, /app-server exploded/);
});

test("ログインシェルが途中で失敗したら、見つかった provider だけを返して失敗を記録する", async () => {
  vi.mocked(resolveCommandPaths).mockResolvedValue({
    found: new Map([["claude", { path: "/bin/claude", pathEnv: "/bin" }]]),
    error: new Error("login shell exited before resolving commands"),
  });
  const { planUsage, pushed } = createMonitor();
  planUsage.start();
  planUsage.stop();
  await flush();

  assert.deepEqual(
    pushed[0].map((usage) => usage.provider),
    ["claude"],
  );
  assert.equal(errors.listErrorNotices().length, 1);
});

test("取得できた枠は取得時刻つきで返る", async () => {
  installOnly("claude");
  answerPlanUsage(async () => ({
    state: "ok",
    fiveHour: { usedPercent: 28, resetsAt: 1786000000000 },
    weekly: { usedPercent: 13, resetsAt: null },
  }));
  const before = Date.now();
  const { planUsage, pushed } = createMonitor();
  planUsage.start();
  planUsage.stop();
  await flush();

  const usage = pushed[0][0];
  assert.equal(usage.state, "ok");
  assert.deepEqual(usage.fiveHour, { usedPercent: 28, resetsAt: 1786000000000 });
  assert.deepEqual(usage.weekly, { usedPercent: 13, resetsAt: null });
  assert.ok(usage.fetchedAt >= before);
});

test("refreshOnce は 1 回取得するだけで定期取得を始めない", async () => {
  installOnly("claude");
  let ticks = 0;
  answerPlanUsage(async () => {
    ticks += 1;
    return { state: "ok", fiveHour: null, weekly: null };
  });
  const { planUsage, pushed } = createMonitor();
  await planUsage.refreshOnce();

  assert.equal(ticks, 1);
  assert.equal(pushed.length, 1);
  // 定期取得が始まっていないので stop() は不要。始まっていれば以降も動き続ける。
  planUsage.stop();
});

test("終了処理に入った後の tick は CLI を起動しない", async () => {
  let resolvePaths = () => {};
  // パスの解決中に終了が始まる状況を作る。
  vi.mocked(resolveCommandPaths).mockImplementation(
    (commands) =>
      new Promise((resolve) => {
        resolvePaths = () =>
          resolve({
            found: new Map(
              commands.map((command) => [command, { path: `/bin/${command}`, pathEnv: "/bin" }]),
            ),
            error: null,
          });
      }),
  );
  let loaded = 0;
  answerPlanUsage(async () => {
    loaded += 1;
    return { state: "ok", fiveHour: null, weekly: null };
  });
  const { planUsage, pushed } = createMonitor();

  planUsage.start();
  await flush();
  await planUsage.stopForShutdown();
  resolvePaths();
  await flush();

  assert.equal(loaded, 0);
  assert.equal(pushed.length, 0);
});

test("最後に取れた一覧を持つ", async () => {
  installOnly("claude");
  const { planUsage } = createMonitor();

  assert.deepEqual(planUsage.getPlanUsages(), []);
  await planUsage.refreshOnce();
  const fetched = planUsage.getPlanUsages();
  assert.deepEqual(
    fetched.map((usage) => usage.provider),
    ["claude"],
  );
});
