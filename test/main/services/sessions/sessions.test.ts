import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, test, vi } from "vitest";
import type { AgentId } from "../../../../src/shared/agents.ts";
import type { StartedAgent } from "../../../../src/main/services/agents/index.ts";
import type {
  TerminalRuntimeInfo,
  TerminalRuntimes as TerminalRuntimesType,
} from "../../../../src/main/services/terminal-runtimes/index.ts";
import type { TerminalLaunchRequest } from "../../../../src/main/services/terminal-runtimes/runtime.ts";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-sessions-test-"));
const yuruHome = path.join(tempDir, "home");
process.env.YURU_METADATA_PATH = path.join(tempDir, "metadata.json");
process.env.YURU_HOME = yuruHome;

const repoPath = path.join(tempDir, "repo");
fs.mkdirSync(repoPath);
execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoPath });
const repoRealPath = fs.realpathSync(repoPath);

const { Agents } = await import("../../../../src/main/services/agents/agents.ts");
const { Errors } = await import("../../../../src/main/services/errors/errors.ts");
const { GitHub } = await import("../../../../src/main/services/github/github.ts");
const { Repos } = await import("../../../../src/main/services/repos/repos.ts");
const { Sessions } = await import("../../../../src/main/services/sessions/sessions.ts");
const { WorktreeFiles } =
  await import("../../../../src/main/services/worktree-files/worktree-files.ts");
const { Worktrees } = await import("../../../../src/main/services/worktrees/worktrees.ts");
const { Topics } = await import("../../../../src/main/services/topics/topics.ts");

interface StartedRuntime {
  terminalRuntimeId: string;
  request: TerminalLaunchRequest;
  info: TerminalRuntimeInfo;
}

// PTY を起動しない TerminalRuntimes。起動を記録し、終了をテストから起こせる。
class FakeTerminalRuntimes {
  readonly started: StartedRuntime[] = [];
  readonly killed: string[] = [];
  private readonly running = new Map<string, TerminalRuntimeInfo>();
  private readonly listeners: Parameters<TerminalRuntimesType["addTerminalRuntimeListener"]>[0][] =
    [];

  addTerminalRuntimeListener(
    listener: Parameters<TerminalRuntimesType["addTerminalRuntimeListener"]>[0],
  ): void {
    this.listeners.push(listener);
  }

  startTerminal(request: TerminalLaunchRequest) {
    const terminalRuntimeId = `runtime-${this.started.length + 1}`;
    this.started.push({ terminalRuntimeId, request, info: request.info });
    this.running.set(terminalRuntimeId, request.info);
    return { terminalRuntimeId, terminal: {} as StartedAgent["terminal"], pid: 1 };
  }

  getInfos(): Map<string, TerminalRuntimeInfo> {
    return new Map(this.running);
  }

  findSessionRuntime(topicId: string, sessionId: string) {
    for (const [terminalRuntimeId, info] of this.running) {
      if (
        info.owner.kind === "session" &&
        info.owner.topicId === topicId &&
        info.owner.sessionId === sessionId
      ) {
        return { terminalRuntimeId, activityState: "working" as const };
      }
    }
    return null;
  }

  setAgentSessionId(terminalRuntimeId: string, agentSessionId: string): void {
    const info = this.running.get(terminalRuntimeId);
    if (info && info.provider !== null) {
      this.running.set(terminalRuntimeId, { ...info, agentSessionId });
    }
  }

  async killTerminalRuntime(terminalRuntimeId: string): Promise<void> {
    this.killed.push(terminalRuntimeId);
    this.exit(terminalRuntimeId);
  }

  exit(terminalRuntimeId: string): void {
    const info = this.running.get(terminalRuntimeId);
    if (!info) {
      return;
    }
    this.running.delete(terminalRuntimeId);
    for (const listener of this.listeners) {
      listener.onExited?.(terminalRuntimeId, info);
    }
  }
}

// 各テストが作った Sessions。テストの後に、端末ごとの Trace2 の見張り (Unix ソケット) を止める。
const createdSessions: InstanceType<typeof Sessions>[] = [];

function createHarness() {
  const errors = new Errors({ onNoticesChanged: () => {} });
  const agents = new Agents({ errors });
  const repos = new Repos({ onRepoListChanged: async () => {} });
  const gitHub = new GitHub({ errors });
  const worktrees = new Worktrees(
    { onRepoListChanged: async () => {}, onPullRequestChanged: () => {} },
    { repos, gitHub, errors },
  );
  const worktreeFiles = new WorktreeFiles({ errors, worktrees });
  const topics = new Topics(
    { onTopicsChanged: async () => {} },
    { repos, worktrees, worktreeFiles, errors },
  );
  const terminalRuntimes = new FakeTerminalRuntimes();
  const changedTopics: string[] = [];
  const changedMainRepos: string[] = [];
  const sessions = new Sessions(
    {
      onTopicSessionsChanged: async (topicId) => {
        changedTopics.push(topicId);
      },
      onMainTerminalsChanged: async (repoId) => {
        changedMainRepos.push(repoId);
      },
    },
    { apiSocketPath: "/tmp/test.sock", yuruCliPath: "/tmp/yuru" },
    {
      repos,
      worktrees,
      topics,
      agents,
      terminalRuntimes: terminalRuntimes as unknown as TerminalRuntimesType,
      errors,
    },
  );
  createdSessions.push(sessions);

  // 起動した CLI が作る session の ID は、テストが resolveSessionId で渡すまで分からない。
  const pendingSessionIds: ((agentSessionId: string) => void)[] = [];
  for (const agent of agents.listAgents()) {
    vi.spyOn(agent, "createSessionLaunch").mockImplementation(async (context) => ({
      cwd: context.repoPath,
      args: ["--session", context.sessionId],
      waitForSessionId: () =>
        new Promise<string>((resolve) => {
          pendingSessionIds.push(resolve);
        }),
    }));
    vi.spyOn(agent, "createResumeLaunch").mockImplementation(async (target) => ({
      cwd: target.cwd,
      args: ["--resume", target.agentSessionId],
    }));
    vi.spyOn(agent, "hasStoredSession").mockResolvedValue(true);
    vi.spyOn(agent, "loadStoredSessionPreview").mockImplementation(async (agentSessionId) => ({
      lastMessage: `preview of ${agentSessionId}`,
      timestamp: 0,
    }));
  }

  return {
    sessions,
    topics,
    errors,
    agents,
    terminalRuntimes,
    changedTopics,
    changedMainRepos,
    resolveSessionId: async (agentSessionId: string) => {
      const resolve = pendingSessionIds.shift();
      assert.ok(resolve);
      resolve(agentSessionId);
      await new Promise((done) => setImmediate(done));
    },
  };
}

async function createTopic(topics: InstanceType<typeof Topics>, name = "Topic"): Promise<string> {
  const result = await topics.createTopic("repo", name);
  assert.ok(result.ok);
  return result.data.topicId;
}

function storedSessions(topics: InstanceType<typeof Topics>, topicId: string) {
  return topics.findTopic(topicId)?.sessions ?? [];
}

beforeEach(() => {
  fs.rmSync(yuruHome, { recursive: true, force: true });
  fs.writeFileSync(
    process.env.YURU_METADATA_PATH!,
    JSON.stringify({ repos: [{ id: "repo", repoPath }] }),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const sessions of createdSessions.splice(0)) {
    sessions.stopAllWorktreeAddWatchers();
  }
});

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("createTopicSession は repo のルートで agent を起動し、session ID が分かったら記録する", async () => {
  const { sessions, topics, terminalRuntimes, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);

  const started = await sessions.createTopicSession(topicId, "claude");

  const [runtime] = terminalRuntimes.started;
  assert.equal(started.terminalRuntimeId, runtime.terminalRuntimeId);
  assert.equal(runtime.request.cwd, repoPath);
  assert.equal(runtime.request.env.YURU_TOPIC_ID, topicId);
  assert.equal(runtime.request.env.YURU_REPO_PATH, repoPath);
  assert.equal(runtime.request.env.YURU_WORKTREE_PATH, undefined);
  assert.equal(runtime.info.owner.kind, "session");
  const [recorded] = storedSessions(topics, topicId);
  assert.deepEqual(
    { provider: recorded.provider, agentSessionId: recorded.agentSessionId },
    { provider: "claude", agentSessionId: null },
  );

  await resolveSessionId("claude-session-1");

  assert.equal(storedSessions(topics, topicId)[0].agentSessionId, "claude-session-1");
  assert.equal(
    terminalRuntimes.getInfos().get(runtime.terminalRuntimeId)?.agentSessionId,
    "claude-session-1",
  );
});

test("session を作る前に終わった session は記録から消し、作った後に終わった session は残す", async () => {
  const { sessions, topics, terminalRuntimes, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);
  await sessions.createTopicSession(topicId, "claude");
  await sessions.createTopicSession(topicId, "codex");
  await resolveSessionId("claude-session-1");

  terminalRuntimes.exit("runtime-1");
  terminalRuntimes.exit("runtime-2");

  assert.deepEqual(
    storedSessions(topics, topicId).map((session) => session.agentSessionId),
    ["claude-session-1"],
  );
});

test("getTopicSessions は topic の session の並びで、動いているかとプレビューを返す", async () => {
  const { sessions, topics, terminalRuntimes, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);
  await sessions.createTopicSession(topicId, "claude");
  await resolveSessionId("claude-session-1");
  await sessions.createTopicSession(topicId, "codex");
  await resolveSessionId("codex-session-1");
  terminalRuntimes.exit("runtime-1");

  const result = await sessions.getTopicSessions(topicId);

  assert.deepEqual(
    result.sessions.map(({ provider, state, preview, terminalRuntimeId }) => ({
      provider,
      state,
      preview,
      terminalRuntimeId,
    })),
    [
      {
        provider: "claude",
        state: "inactive",
        preview: "preview of claude-session-1",
        terminalRuntimeId: null,
      },
      {
        provider: "codex",
        state: "active",
        preview: "preview of codex-session-1",
        terminalRuntimeId: "runtime-2",
      },
    ],
  );
});

test("resumeTopicSession は記録した cwd で再開し、動いていれば同じ runtime を返す", async () => {
  const { sessions, topics, terminalRuntimes, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);
  await sessions.createTopicSession(topicId, "claude");
  await resolveSessionId("claude-session-1");
  terminalRuntimes.exit("runtime-1");
  const [{ sessionId }] = storedSessions(topics, topicId);

  const resumed = await sessions.resumeTopicSession(topicId, sessionId);
  const again = await sessions.resumeTopicSession(topicId, sessionId);

  assert.deepEqual(resumed, { ok: true, data: { terminalRuntimeId: "runtime-2" } });
  assert.deepEqual(again, resumed);
  assert.deepEqual(terminalRuntimes.started[1].request.startupCommand?.args, [
    "--resume",
    "claude-session-1",
  ]);
  assert.equal(terminalRuntimes.started[1].request.cwd, repoPath);
  assert.equal(terminalRuntimes.started.length, 2);
});

test("resumeTopicSession は agent の履歴から消えた session を記録から外す", async () => {
  const { sessions, topics, terminalRuntimes, resolveSessionId, agents } = createHarness();
  const topicId = await createTopic(topics);
  await sessions.createTopicSession(topicId, "claude");
  await resolveSessionId("claude-session-1");
  terminalRuntimes.exit("runtime-1");
  vi.spyOn(agents.getAgent("claude"), "hasStoredSession").mockResolvedValue(false);
  const [{ sessionId }] = storedSessions(topics, topicId);

  await assert.rejects(() => sessions.resumeTopicSession(topicId, sessionId), /no longer exists/);

  assert.deepEqual(storedSessions(topics, topicId), []);
});

test("detachTopicSession は動いている session を外させず、止まっていれば記録だけ外す", async () => {
  const { sessions, topics, terminalRuntimes, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);
  await sessions.createTopicSession(topicId, "claude");
  await resolveSessionId("claude-session-1");
  const [{ sessionId }] = storedSessions(topics, topicId);

  await assert.rejects(() => sessions.detachTopicSession(topicId, sessionId), /still running/);
  terminalRuntimes.exit("runtime-1");
  await sessions.detachTopicSession(topicId, sessionId);

  assert.deepEqual(storedSessions(topics, topicId), []);
});

test("reorderTopicSessions は顔ぶれが同じときだけ並びを書く", async () => {
  const { sessions, topics, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);
  for (const provider of ["claude", "codex"] satisfies AgentId[]) {
    await sessions.createTopicSession(topicId, provider);
    await resolveSessionId(`${provider}-session`);
  }
  const [first, second] = storedSessions(topics, topicId).map((session) => session.sessionId);

  await sessions.reorderTopicSessions(topicId, [second]);
  assert.deepEqual(
    storedSessions(topics, topicId).map((session) => session.sessionId),
    [first, second],
  );
  await sessions.reorderTopicSessions(topicId, [second, first]);
  assert.deepEqual(
    storedSessions(topics, topicId).map((session) => session.sessionId),
    [second, first],
  );
});

test("createSessionFromApi は topic の外からなら、prompt の 1 行目を名前にした topic を repo に作る", async () => {
  const { sessions, topics, terminalRuntimes } = createHarness();

  const result = await sessions.createSessionFromApi({
    topicId: null,
    repoPath,
    worktreePath: null,
    provider: "codex",
    initialPrompt: "Fix the flaky test\nDetails follow.",
  });

  assert.ok(result.ok);
  const topic = topics.findTopic(result.data.topicId);
  assert.equal(topic?.name, "Fix the flaky test");
  assert.equal(topic?.sessions.length, 1);
  assert.equal(terminalRuntimes.started[0].request.env.YURU_TOPIC_ID, result.data.topicId);
});

test("createSessionFromApi は topicName があれば、prompt より優先してその名前で新しい topic を作る", async () => {
  const { sessions, topics, terminalRuntimes } = createHarness();

  const result = await sessions.createSessionFromApi({
    topicId: null,
    topicName: "  Release prep  ",
    repoPath,
    worktreePath: null,
    provider: "codex",
    initialPrompt: "This prompt should not become the topic name.",
  });

  assert.ok(result.ok);
  const topic = topics.findTopic(result.data.topicId);
  assert.equal(topic?.name, "Release prep");
  assert.equal(topic?.sessions.length, 1);
  assert.equal(terminalRuntimes.started[0].request.env.YURU_TOPIC_ID, result.data.topicId);
});

test("createSessionFromApi は topic の端末からなら同じ topic に session を加え、worktree を紐づける", async () => {
  const { sessions, topics } = createHarness();
  const topicId = await createTopic(topics);
  const worktreePath = path.join(repoRealPath, ".yuru", "worktrees", "child");

  const result = await sessions.createSessionFromApi({
    topicId,
    repoPath,
    worktreePath,
    provider: "claude",
  });

  assert.deepEqual(result, { ok: true, data: { topicId, provider: "claude" } });
  assert.deepEqual(topics.findTopic(topicId)?.worktrees, [{ worktreePath, createdByTopic: false }]);
  assert.equal(storedSessions(topics, topicId).length, 1);
});

test("createSessionFromApi は登録されていない repo の path を拒否して Errors に残す", async () => {
  const { sessions, errors } = createHarness();

  const result = await sessions.createSessionFromApi({
    topicId: null,
    repoPath: path.join(tempDir, "unknown"),
    worktreePath: null,
    provider: "claude",
  });

  assert.equal(result.ok, false);
  assert.equal(errors.listErrorNotices().length, 1);
});

test("openMainTerminal は topic を持たない素のターミナルを repo のルートで開く", async () => {
  const { sessions, terminalRuntimes, changedMainRepos } = createHarness();

  await sessions.openMainTerminal("repo");
  await sessions.openMainTerminal("repo");

  assert.deepEqual(sessions.listMainTerminals("repo"), ["runtime-1", "runtime-2"]);
  const [runtime] = terminalRuntimes.started;
  assert.equal(runtime.request.cwd, repoPath);
  assert.equal(runtime.request.env.YURU_TOPIC_ID, undefined);
  assert.equal(runtime.request.startupCommand, undefined);
  assert.deepEqual(changedMainRepos, ["repo", "repo"]);
});

test("topic を閉じると、その topic の session の runtime だけを止める", async () => {
  const { sessions, topics, terminalRuntimes } = createHarness();
  const closingTopicId = await createTopic(topics, "Closing");
  const keptTopicId = await createTopic(topics, "Kept");
  await sessions.createTopicSession(closingTopicId, "claude");
  await sessions.createTopicSession(keptTopicId, "claude");
  await sessions.openMainTerminal("repo");

  await topics.closeTopic(closingTopicId);

  assert.deepEqual(terminalRuntimes.killed, ["runtime-1"]);
  assert.equal(topics.findTopic(closingTopicId), null);
});
