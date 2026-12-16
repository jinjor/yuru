import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, test, vi } from "vitest";
import type { AgentId } from "../../../../src/shared/agents.ts";
import type { Agent } from "../../../../src/main/services/agents/index.ts";
import type { WorktreeSessionHint } from "../../../../src/main/services/agents/session-detection.ts";
import type { TerminalRuntimeInfo } from "../../../../src/main/services/terminal-runtimes/index.ts";
import type { AgentActivityState } from "../../../../src/shared/terminal-runtimes.ts";

type StoredSessionSnapshot = Awaited<ReturnType<Agent["loadStoredSessions"]>>[number];

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-sessions-test-"));
const metadataPath = path.join(tempDir, "metadata.json");
process.env.YURU_METADATA_PATH = metadataPath;
process.env.YURU_HOME = tempDir;

const { Agents } = await import("../../../../src/main/services/agents/agents.ts");
const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { Sessions } = await import("../../../../src/main/services/sessions/sessions.ts");
const { TerminalRuntimes } =
  await import("../../../../src/main/services/terminal-runtimes/terminal-runtimes.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");
const { attachPrimarySessionByPath, detachPrimarySessionByPath, upsertTaskWorktree } =
  await import("../../../../src/main/services/sessions/primary-session-metadata.ts");
const { toWorktreeId } =
  await import("../../../../src/main/services/worktrees/worktree-identity.ts");

function createHarness(options: {
  hints?: (worktreePaths: readonly string[]) => Promise<WorktreeSessionHint[]>;
  snapshots?: () => Promise<StoredSessionSnapshot[]>;
  preview?: (provider: AgentId, agentSessionId: string) => Promise<string | null>;
}) {
  const errors = new Errors({ noticesChanged: () => {} });
  const agents = new Agents({ errors });
  const repos = new Repos({ repoListChanged: async () => {} });
  const gitHub = new GitHub({ errors });
  const worktrees = new Worktrees(
    { notifyRepoListChanged: async () => {}, pullRequestChanged: () => {} },
    { repos, gitHub, errors },
  );
  const terminalRuntimes = new TerminalRuntimes(
    { ptyData: () => {}, terminalRuntimeExited: () => {} },
    { agents, errors },
  );
  const sessions = new Sessions(
    { worktreeSessionsChanged: async () => {} },
    { apiSocketPath: "/tmp/test.sock", yuruCliPath: "/tmp/yuru" },
    { repos, worktrees, agents, terminalRuntimes, errors },
  );

  let hintScans = 0;
  for (const agent of agents.listAgents()) {
    vi.spyOn(agent, "loadStoredSessions").mockImplementation(async () => {
      if (agent.id !== "codex" || !options.snapshots) {
        return [];
      }
      return options.snapshots();
    });
    vi.spyOn(agent, "loadWorktreeSessionHints").mockImplementation(async (worktreePaths) => {
      if (agent.id !== "codex") {
        return [];
      }
      hintScans += 1;
      return options.hints ? options.hints(worktreePaths) : [];
    });
    vi.spyOn(agent, "loadStoredSessionPreview").mockImplementation(async (agentSessionId) => {
      const lastMessage = options.preview ? await options.preview(agent.id, agentSessionId) : null;
      return lastMessage === null ? null : { lastMessage, timestamp: 0 };
    });
  }

  return {
    sessions,
    errors,
    getHintScans: () => hintScans,
    // 動いている端末を、PTY を起動せずに与える。
    setRunningTerminals: (
      runtimes: {
        terminalRuntimeId: string;
        info: TerminalRuntimeInfo;
        activityState: AgentActivityState;
      }[],
    ) => {
      vi.spyOn(terminalRuntimes, "getInfos").mockReturnValue(
        new Map(runtimes.map((runtime) => [runtime.terminalRuntimeId, runtime.info])),
      );
      vi.spyOn(terminalRuntimes, "findAgentSessionRuntime").mockImplementation(
        (provider, agentSessionId) => {
          const runtime = runtimes.find(
            ({ info }) => info.provider === provider && info.agentSessionId === agentSessionId,
          );
          return runtime
            ? { terminalRuntimeId: runtime.terminalRuntimeId, activityState: runtime.activityState }
            : null;
        },
      );
      vi.spyOn(terminalRuntimes, "listUnresolvedAgentRuntimes").mockReturnValue(
        runtimes.flatMap(({ terminalRuntimeId, info, activityState }) =>
          info.provider !== null && info.agentSessionId === null
            ? [
                {
                  terminalRuntimeId,
                  provider: info.provider,
                  launchWorktreePath: info.launchWorktreePath,
                  activityState,
                },
              ]
            : [],
        ),
      );
    },
  };
}

beforeEach(() => {
  fs.rmSync(metadataPath, { force: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function snapshot(
  agentSessionId: string,
  project: string,
  timestamp: number,
): StoredSessionSnapshot {
  return {
    provider: "codex",
    agentSessionId,
    project,
    timestamp,
    lastMessage: "",
  };
}

test("worktree ごとに走査結果をキャッシュし、forgetSuggestedSessions で再走査する", async () => {
  const worktreePath = path.join(tempDir, "wt-a");
  const worktreeId = toWorktreeId("repo-1", worktreePath);
  const { sessions, getHintScans } = createHarness({
    snapshots: async () => [snapshot("s1", worktreePath, 10)],
    hints: async () => [{ provider: "codex", agentSessionId: "s1", worktreePath, worktreeRank: 0 }],
    preview: async () => "first preview",
  });

  const first = await sessions.getSuggestedSessions(worktreeId);
  const second = await sessions.getSuggestedSessions(worktreeId);

  assert.equal(getHintScans(), 1);
  assert.equal(first.length, 1);
  assert.deepEqual(second, first);

  sessions.forgetSuggestedSessions(worktreeId);
  await sessions.getSuggestedSessions(worktreeId);
  assert.equal(getHintScans(), 2);
});

test("primary の追加と detach は再走査なしで除外結果に反映される", async () => {
  const worktreePath = path.join(tempDir, "wt-b");
  const worktreeId = toWorktreeId("repo-1", worktreePath);
  upsertTaskWorktree("repo-1", worktreePath);

  const { sessions, getHintScans } = createHarness({
    snapshots: async () => [snapshot("s1", worktreePath, 5), snapshot("s2", worktreePath, 9)],
    hints: async () => [
      { provider: "codex", agentSessionId: "s1", worktreePath, worktreeRank: 0 },
      { provider: "codex", agentSessionId: "s2", worktreePath, worktreeRank: 1 },
    ],
    preview: async (_provider, id) => `preview:${id}`,
  });

  const initial = await sessions.getSuggestedSessions(worktreeId);
  assert.deepEqual(
    initial.map((item) => item.agentSessionKey),
    ["codex:s1", "codex:s2"],
  );

  attachPrimarySessionByPath(worktreePath, { provider: "codex", agentSessionId: "s1" });
  const afterAttach = await sessions.getSuggestedSessions(worktreeId);
  assert.deepEqual(
    afterAttach.map((item) => item.agentSessionKey),
    ["codex:s2"],
  );

  detachPrimarySessionByPath(worktreePath, { provider: "codex", agentSessionId: "s1" });
  const afterDetach = await sessions.getSuggestedSessions(worktreeId);
  assert.deepEqual(
    afterDetach.map((item) => item.agentSessionKey),
    ["codex:s1", "codex:s2"],
  );
  assert.equal(getHintScans(), 1);
});

test("キャッシュした候補に対して最新の preview を都度読み込み、並びと timestamp を保つ", async () => {
  const worktreePath = path.join(tempDir, "wt-c");
  const worktreeId = toWorktreeId("repo-1", worktreePath);
  let currentPreview = "old preview";

  const { sessions, getHintScans } = createHarness({
    snapshots: async () => [snapshot("s1", worktreePath, 5), snapshot("s2", worktreePath, 9)],
    hints: async () => [
      { provider: "codex", agentSessionId: "s1", worktreePath, worktreeRank: 0 },
      { provider: "codex", agentSessionId: "s2", worktreePath, worktreeRank: 1 },
    ],
    preview: async (_provider, id) => (id === "s1" ? currentPreview : "static"),
  });

  const first = await sessions.getSuggestedSessions(worktreeId);
  assert.equal(first[0]?.preview, "old preview");

  currentPreview = "updated preview";
  const second = await sessions.getSuggestedSessions(worktreeId);
  assert.equal(getHintScans(), 1);
  assert.deepEqual(
    second.map((item) => [item.agentSessionKey, item.preview, item.timestamp]),
    [
      ["codex:s1", "updated preview", 5],
      ["codex:s2", "static", 9],
    ],
  );
});

test("走査が失敗したら Errors に記録し、forget 後に再試行できる", async () => {
  const worktreePath = path.join(tempDir, "wt-d");
  const worktreeId = toWorktreeId("repo-1", worktreePath);
  let shouldFail = true;

  const { sessions, errors, getHintScans } = createHarness({
    snapshots: async () => [snapshot("s1", worktreePath, 1)],
    hints: async () => {
      if (shouldFail) {
        throw new Error("scan failed");
      }
      return [{ provider: "codex", agentSessionId: "s1", worktreePath, worktreeRank: 0 }];
    },
  });

  vi.spyOn(console, "error").mockImplementation(() => {});
  assert.deepEqual(await sessions.getSuggestedSessions(worktreeId), []);
  assert.equal(errors.listErrorNotices().length, 1);
  assert.deepEqual(await sessions.getSuggestedSessions(worktreeId), []);
  assert.equal(getHintScans(), 1);

  shouldFail = false;
  sessions.forgetSuggestedSessions(worktreeId);
  const retried = await sessions.getSuggestedSessions(worktreeId);
  assert.equal(getHintScans(), 2);
  assert.deepEqual(
    retried.map((item) => item.agentSessionKey),
    ["codex:s1"],
  );
});

test("primary session に、動いている runtime とその活動状態、保存済みの最新メッセージを載せる", async () => {
  const worktreePath = path.join(tempDir, "wt-e");
  const worktreeId = toWorktreeId("repo-1", worktreePath);
  upsertTaskWorktree("repo-1", worktreePath);
  attachPrimarySessionByPath(worktreePath, { provider: "codex", agentSessionId: "codex-1" });
  attachPrimarySessionByPath(worktreePath, { provider: "claude", agentSessionId: "claude-1" });

  const { sessions, setRunningTerminals } = createHarness({
    preview: async (_provider, id) => (id === "codex-1" ? "latest message" : null),
  });
  setRunningTerminals([
    {
      terminalRuntimeId: "runtime-1",
      info: {
        provider: "codex",
        agentSessionId: "codex-1",
        launchWorktreePath: worktreePath,
        startedAt: 0,
      },
      activityState: "working",
    },
  ]);

  assert.deepEqual((await sessions.getWorktreeSessions(worktreeId)).primarySessions, [
    {
      provider: "codex",
      agentSessionKey: "codex:codex-1",
      activeTerminalRuntimeId: "runtime-1",
      state: "active",
      activityState: "working",
      preview: "latest message",
    },
    {
      provider: "claude",
      agentSessionKey: "claude:claude-1",
      activeTerminalRuntimeId: null,
      state: "inactive",
      activityState: "waiting",
      preview: "",
    },
  ]);
});

test("session ID 未確定の runtime は primary が 1 件も無い時だけ行になる", async () => {
  const worktreePath = path.join(tempDir, "wt-f");
  const worktreeId = toWorktreeId("repo-1", worktreePath);
  upsertTaskWorktree("repo-1", worktreePath);

  const { sessions, setRunningTerminals } = createHarness({});
  setRunningTerminals([
    {
      terminalRuntimeId: "runtime-pending",
      info: {
        provider: "devin",
        agentSessionId: null,
        launchWorktreePath: worktreePath,
        startedAt: 0,
      },
      activityState: "working",
    },
  ]);

  assert.deepEqual((await sessions.getWorktreeSessions(worktreeId)).primarySessions, [
    {
      provider: "devin",
      agentSessionKey: null,
      activeTerminalRuntimeId: "runtime-pending",
      state: "active",
      activityState: "working",
      preview: "",
    },
  ]);

  attachPrimarySessionByPath(worktreePath, { provider: "codex", agentSessionId: "codex-1" });
  assert.deepEqual(
    (await sessions.getWorktreeSessions(worktreeId)).primarySessions.map(
      (item) => item.agentSessionKey,
    ),
    ["codex:codex-1"],
  );
});

test("suggested session に、動いている runtime とその活動状態を載せる", async () => {
  const worktreePath = path.join(tempDir, "wt-g");
  const worktreeId = toWorktreeId("repo-1", worktreePath);

  const { sessions, setRunningTerminals } = createHarness({
    snapshots: async () => [snapshot("s1", worktreePath, 3)],
    hints: async () => [{ provider: "codex", agentSessionId: "s1", worktreePath, worktreeRank: 0 }],
    preview: async () => "hello",
  });
  setRunningTerminals([
    {
      terminalRuntimeId: "runtime-2",
      info: {
        provider: "codex",
        agentSessionId: "s1",
        launchWorktreePath: worktreePath,
        startedAt: 0,
      },
      activityState: "working",
    },
  ]);

  assert.deepEqual(await sessions.getSuggestedSessions(worktreeId), [
    {
      provider: "codex",
      agentSessionKey: "codex:s1",
      activeTerminalRuntimeId: "runtime-2",
      state: "active",
      activityState: "working",
      preview: "hello",
      timestamp: 3,
    },
  ]);
});

test("非対応 provider の primary session が残っていても表示対象から除き、他を壊さない", async () => {
  const worktreeA = path.join(tempDir, "wt-legacy-mixed");
  const worktreeB = path.join(tempDir, "wt-legacy-only");
  const worktreeAId = toWorktreeId("repo-1", worktreeA);
  const worktreeBId = toWorktreeId("repo-1", worktreeB);
  fs.writeFileSync(
    metadataPath,
    JSON.stringify({
      repos: [],
      taskWorktrees: [
        {
          repoId: "repo-1",
          worktreePath: worktreeA,
          primarySessions: [
            { provider: "kimi", agentSessionId: "kimi-1" },
            { provider: "codex", agentSessionId: "codex-1" },
          ],
        },
        {
          repoId: "repo-1",
          worktreePath: worktreeB,
          primarySessions: [{ provider: "kimi", agentSessionId: "kimi-2" }],
        },
      ],
    }),
  );

  const { sessions, setRunningTerminals } = createHarness({
    preview: async () => "hello",
  });
  setRunningTerminals([
    {
      terminalRuntimeId: "runtime-pending",
      info: {
        provider: "devin",
        agentSessionId: null,
        launchWorktreePath: worktreeB,
        startedAt: 0,
      },
      activityState: "working",
    },
  ]);

  assert.deepEqual(
    (await sessions.getWorktreeSessions(worktreeAId)).primarySessions.map(
      (item) => item.agentSessionKey,
    ),
    ["codex:codex-1"],
  );
  // 非対応の primary しか無い worktree でも、ID 未確定の runtime を隠さない。
  assert.deepEqual((await sessions.getWorktreeSessions(worktreeBId)).primarySessions, [
    {
      provider: "devin",
      agentSessionKey: null,
      activeTerminalRuntimeId: "runtime-pending",
      state: "active",
      activityState: "working",
      preview: "",
    },
  ]);
});
