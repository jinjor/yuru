import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { AgentId } from "../../../../src/shared/agents.ts";
import type { ProviderPlanUsage } from "../../../../src/shared/plan-usage.ts";
import { Agents } from "../../../../src/main/services/agents/agents.ts";
import { Errors } from "../../../../src/main/services/errors/errors.ts";
import { GitHub } from "../../../../src/main/services/github/github.ts";
import { PlanUsage } from "../../../../src/main/services/plan-usage/plan-usage.ts";
import { RateLimit } from "../../../../src/main/services/rate-limit/rate-limit.ts";
import { Repos } from "../../../../src/main/services/repos/repos.ts";
import { Sessions } from "../../../../src/main/services/sessions/sessions.ts";
import { Worktrees } from "../../../../src/main/services/worktrees/worktrees.ts";

function exhaustedUsage(provider: AgentId, resetsAt: number | null): ProviderPlanUsage {
  return {
    provider,
    state: "ok",
    fiveHour: { usedPercent: 100, resetsAt },
    weekly: null,
    fetchedAt: Date.now(),
  };
}

function normalUsage(provider: AgentId): ProviderPlanUsage {
  return {
    provider,
    state: "ok",
    fiveHour: { usedPercent: 40, resetsAt: Date.now() + 60_000 },
    weekly: null,
    fetchedAt: Date.now(),
  };
}

let activeRateLimits: RateLimit[] = [];

function createHarness(options: {
  usages?: () => ProviderPlanUsage[];
  running?: () => Map<string, { provider: AgentId; agentSessionId: string }>;
  isStopped?: (provider: AgentId, agentSessionId: string) => Promise<boolean>;
}): {
  rateLimit: RateLimit;
  resumed: Array<{ terminalRuntimeId: string; text: string }>;
  emitExit: (terminalRuntimeId: string) => void;
} {
  const errors = new Errors({ noticesChanged: () => {} });
  const agents = new Agents({ errors });
  const repos = new Repos({ repoListChanged: async () => {} });
  const gitHub = new GitHub({ errors, repos });
  const worktrees = new Worktrees(
    { notifyRepoListChanged: async () => {}, pullRequestChanged: () => {} },
    { repos, gitHub, errors },
  );
  const planUsage = new PlanUsage({ errors, agents });
  const sessions = new Sessions(
    {
      ptyData: () => {},
      terminalRuntimeExited: () => {},
      worktreeSessionsChanged: async () => {},
    },
    { apiSocketPath: "/tmp/test.sock", yuruCliPath: "/tmp/yuru" },
    { repos, worktrees, agents, errors },
  );

  const resumed: Array<{ terminalRuntimeId: string; text: string }> = [];
  const exitListeners: Array<(terminalRuntimeId: string) => void> = [];

  vi.spyOn(planUsage, "getPlanUsages").mockImplementation(() => options.usages?.() ?? []);
  vi.spyOn(sessions, "getRunningAgentSessions").mockImplementation(
    () => options.running?.() ?? new Map(),
  );
  vi.spyOn(sessions, "clearAndSubmitInput").mockImplementation(async (terminalRuntimeId, text) => {
    resumed.push({ terminalRuntimeId, text });
  });
  vi.spyOn(sessions, "addTerminalRuntimeExitListener").mockImplementation((listener) => {
    exitListeners.push(listener);
  });
  for (const agent of agents.listAgents()) {
    if (agent.isStoppedByRateLimit) {
      vi.spyOn(agent, "isStoppedByRateLimit").mockImplementation((agentSessionId) =>
        options.isStopped ? options.isStopped(agent.id, agentSessionId) : Promise.resolve(false),
      );
    }
  }

  const rateLimit = new RateLimit({ stopsChanged: () => {} }, { sessions, planUsage, agents });
  activeRateLimits.push(rateLimit);
  return {
    rateLimit,
    resumed,
    emitExit: (terminalRuntimeId) => {
      for (const listener of exitListeners) {
        listener(terminalRuntimeId);
      }
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-10T00:00:00Z"));
});

afterEach(() => {
  for (const rateLimit of activeRateLimits) {
    rateLimit.stopWatchingRateLimits();
  }
  activeRateLimits = [];
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("利用率が 100% でトランスクリプトも停止を示している runtime を検出する", async () => {
  const resetsAt = Date.now() + 60_000;
  const { rateLimit } = createHarness({
    usages: () => [exhaustedUsage("claude", resetsAt), normalUsage("codex")],
    running: () =>
      new Map([
        ["rt-claude", { provider: "claude", agentSessionId: "s-1" }],
        ["rt-codex", { provider: "codex", agentSessionId: "s-2" }],
      ]),
    isStopped: async (_provider, sessionId) => sessionId === "s-1",
  });

  await vi.advanceTimersByTimeAsync(5000);

  assert.deepEqual(rateLimit.getRateLimitStop("rt-claude"), {
    provider: "claude",
    resetsAt,
    continueWhenReset: false,
  });
  assert.equal(rateLimit.getRateLimitStop("rt-codex"), null);
});

test("過ぎたリセット時刻の 100% 表示では新規停止を作らない", async () => {
  const pastReset = Date.now() - 1000;
  const { rateLimit } = createHarness({
    usages: () => [exhaustedUsage("claude", pastReset)],
    running: () => new Map([["rt-1", { provider: "claude", agentSessionId: "s-1" }]]),
    isStopped: async () => true,
  });

  await vi.advanceTimersByTimeAsync(5000);

  assert.equal(rateLimit.getRateLimitStop("rt-1"), null);
});

test("解除時刻にまだ止まっていれば continue を送り、人が既に再開していれば送らない", async () => {
  const resetsAt = Date.now() + 20_000;
  let claudeStopped = true;
  let codexStopped = true;
  const { rateLimit, resumed } = createHarness({
    usages: () => [exhaustedUsage("claude", resetsAt), exhaustedUsage("codex", resetsAt)],
    running: () =>
      new Map([
        ["rt-claude", { provider: "claude", agentSessionId: "s-claude" }],
        ["rt-codex", { provider: "codex", agentSessionId: "s-codex" }],
      ]),
    isStopped: async (_provider, sessionId) =>
      sessionId === "s-claude" ? claudeStopped : codexStopped,
  });

  await vi.advanceTimersByTimeAsync(5000);
  rateLimit.setContinueWhenRateLimitResets("rt-claude", true);
  rateLimit.setContinueWhenRateLimitResets("rt-codex", true);

  // 解除時刻の直前に codex だけ人が自分で再開した想定。
  codexStopped = false;
  await vi.advanceTimersByTimeAsync(15_000);

  assert.equal(rateLimit.getRateLimitStop("rt-claude"), null);
  assert.equal(rateLimit.getRateLimitStop("rt-codex"), null);
  assert.deepEqual(resumed, [{ terminalRuntimeId: "rt-claude", text: "continue" }]);
});

test("resetsAt が null の停止では continueWhenReset を有効にできない", async () => {
  const { rateLimit } = createHarness({
    usages: () => [exhaustedUsage("claude", null)],
    running: () => new Map([["rt-1", { provider: "claude", agentSessionId: "s-1" }]]),
    isStopped: async () => true,
  });

  await vi.advanceTimersByTimeAsync(5000);
  rateLimit.setContinueWhenRateLimitResets("rt-1", true);

  assert.equal(rateLimit.getRateLimitStop("rt-1")?.continueWhenReset, false);
});

test("runtime が終了すると停止記録と解除予約を外す", async () => {
  const resetsAt = Date.now() + 20_000;
  const running = new Map<string, { provider: AgentId; agentSessionId: string }>([
    ["rt-1", { provider: "claude", agentSessionId: "s-1" }],
  ]);
  const { rateLimit, resumed, emitExit } = createHarness({
    usages: () => [exhaustedUsage("claude", resetsAt)],
    running: () => running,
    isStopped: async () => true,
  });

  await vi.advanceTimersByTimeAsync(5000);
  rateLimit.setContinueWhenRateLimitResets("rt-1", true);
  running.delete("rt-1");
  emitExit("rt-1");

  assert.equal(rateLimit.getRateLimitStop("rt-1"), null);
  await vi.advanceTimersByTimeAsync(20_000);
  assert.deepEqual(resumed, []);
});

test("確認中に入った continueWhenReset の指定を次の反映で上書きせず保持する", async () => {
  const resetsAt = Date.now() + 30_000;
  let resolveCheck: ((stopped: boolean) => void) | null = null;
  let blockCheck = false;
  const { rateLimit } = createHarness({
    usages: () => [exhaustedUsage("claude", resetsAt)],
    running: () => new Map([["rt-1", { provider: "claude", agentSessionId: "s-1" }]]),
    isStopped: () => {
      if (!blockCheck) {
        return Promise.resolve(true);
      }
      return new Promise<boolean>((resolve) => {
        resolveCheck = resolve;
      });
    },
  });

  await vi.advanceTimersByTimeAsync(5000);
  assert.equal(rateLimit.getRateLimitStop("rt-1")?.continueWhenReset, false);

  blockCheck = true;
  await vi.advanceTimersByTimeAsync(5000);
  assert.ok(resolveCheck);
  rateLimit.setContinueWhenRateLimitResets("rt-1", true);
  (resolveCheck as (stopped: boolean) => void)(true);
  await Promise.resolve();

  assert.equal(rateLimit.getRateLimitStop("rt-1")?.continueWhenReset, true);
});

test("stop 後に進行中の確認が終わっても停止記録を戻さない", async () => {
  const resetsAt = Date.now() + 30_000;
  let resolveCheck: ((stopped: boolean) => void) | null = null;
  const { rateLimit } = createHarness({
    usages: () => [exhaustedUsage("claude", resetsAt)],
    running: () => new Map([["rt-1", { provider: "claude", agentSessionId: "s-1" }]]),
    isStopped: () =>
      new Promise<boolean>((resolve) => {
        resolveCheck = resolve;
      }),
  });

  await vi.advanceTimersByTimeAsync(5000);
  assert.ok(resolveCheck);
  rateLimit.stopWatchingRateLimits();
  (resolveCheck as (stopped: boolean) => void)(true);
  await Promise.resolve();

  assert.equal(rateLimit.getRateLimitStop("rt-1"), null);
});
