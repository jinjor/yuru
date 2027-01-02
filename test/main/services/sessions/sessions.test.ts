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
const { Filesystem } = await import("../../../../src/main/services/filesystem/filesystem.ts");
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

  reorderTerminalRuntimes(terminalRuntimeIds: readonly string[]): boolean {
    const unique = new Set(terminalRuntimeIds);
    if (
      unique.size !== terminalRuntimeIds.length ||
      !terminalRuntimeIds.every((id) => this.running.has(id))
    ) {
      return false;
    }
    for (const id of terminalRuntimeIds) {
      const info = this.running.get(id)!;
      this.running.delete(id);
      this.running.set(id, info);
    }
    return true;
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
  const filesystem = new Filesystem({ errors });
  const worktreeFiles = new WorktreeFiles({ worktrees, filesystem });
  const topics = new Topics(
    { onTopicsChanged: async () => {} },
    { repos, worktrees, worktreeFiles, errors },
  );
  const terminalRuntimes = new FakeTerminalRuntimes();
  const changedTopics: string[] = [];
  const sessions = new Sessions(
    {
      onTopicSessionsChanged: async (topicId) => {
        changedTopics.push(topicId);
      },
    },
    { apiSocketPath: "/tmp/test.sock", yuruCliPath: "/tmp/yuru" },
    {
      repos,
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

test("reorderTopicSessions は顔ぶれが同じときだけ並びを書き、稼働中セッションのタブ枠も連動させる", async () => {
  const { sessions, topics, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);
  const firstRun = await sessions.createTopicSession(topicId, "claude");
  await resolveSessionId("claude-session");
  const terminal = await sessions.openTopicTerminal(topicId);
  const secondRun = await sessions.createTopicSession(topicId, "codex");
  await resolveSessionId("codex-session");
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
  assert.deepEqual((await sessions.getTopicSessions(topicId)).tabRuntimeIds, [
    secondRun.terminalRuntimeId,
    terminal.terminalRuntimeId,
    firstRun.terminalRuntimeId,
  ]);
});

test("createSessionFromApi は新しい topic を指定した名前で作り session を始める", async () => {
  const { sessions, topics, terminalRuntimes } = createHarness();

  const result = await sessions.createSessionFromApi({
    kind: "new-topic",
    topicName: "  Release prep  ",
    repoPath,
    provider: "codex",
    initialPrompt: "This prompt should not become the topic name.",
  });

  assert.ok(result.ok);
  const topic = topics.findTopic(result.data.topicId);
  assert.equal(topic?.name, "Release prep");
  assert.equal(topic?.sessions.length, 1);
  assert.equal(terminalRuntimes.started[0].request.env.YURU_TOPIC_ID, result.data.topicId);
});

test("createSessionFromApi は topic の端末からなら同じ topic に session を加える", async () => {
  const { sessions, topics } = createHarness();
  const topicId = await createTopic(topics);

  const result = await sessions.createSessionFromApi({
    kind: "existing-topic",
    topicId,
    provider: "claude",
  });

  assert.deepEqual(result, { ok: true, data: { topicId, provider: "claude" } });
  assert.deepEqual(topics.findTopic(topicId)?.worktrees, []);
  assert.equal(storedSessions(topics, topicId).length, 1);
});

test("createSessionFromApi は登録されていない repo の path を拒否して Errors に残す", async () => {
  const { sessions, errors } = createHarness();

  const result = await sessions.createSessionFromApi({
    kind: "new-topic",
    repoPath: path.join(tempDir, "unknown"),
    topicName: "New feature",
    provider: "claude",
  });

  assert.equal(result.ok, false);
  assert.equal(errors.listErrorNotices().length, 1);
});

test("openTopicTerminal は素のシェルを repo のルートで topic の端末として開く", async () => {
  const { sessions, topics, terminalRuntimes, changedTopics } = createHarness();
  const topicId = await createTopic(topics);

  const started = await sessions.openTopicTerminal(topicId);

  const [runtime] = terminalRuntimes.started;
  assert.equal(started.terminalRuntimeId, runtime.terminalRuntimeId);
  assert.equal(runtime.request.cwd, repoPath);
  assert.equal(runtime.request.env.YURU_TOPIC_ID, topicId);
  assert.equal(runtime.request.env.YURU_REPO_PATH, repoPath);
  assert.match(runtime.request.env.GIT_TRACE2_EVENT, /^af_unix:/);
  assert.equal(runtime.request.startupCommand, undefined);
  assert.deepEqual(changedTopics, [topicId]);
  assert.deepEqual(storedSessions(topics, topicId), []);
  await assert.rejects(() => sessions.openTopicTerminal("gone"), /no longer exists/);
});

test("素のターミナルの番号は topic ごとに増え続け、閉じても戻らない", async () => {
  const { sessions, topics, terminalRuntimes } = createHarness();
  const topicId = await createTopic(topics);
  const otherTopicId = await createTopic(topics, "Other");
  const listNumbers = async (id: string) =>
    (await sessions.getTopicSessions(id)).terminals.map((terminal) => terminal.number);

  await sessions.openTopicTerminal(topicId);
  await sessions.openTopicTerminal(topicId);
  await sessions.openTopicTerminal(otherTopicId);
  assert.deepEqual(await listNumbers(topicId), [1, 2]);
  assert.deepEqual(await listNumbers(otherTopicId), [1]);

  terminalRuntimes.exit("runtime-1");
  terminalRuntimes.exit("runtime-2");
  assert.deepEqual(await listNumbers(topicId), []);
  await sessions.openTopicTerminal(topicId);
  assert.deepEqual(await listNumbers(topicId), [3]);
});

test("タブの並びは開いた順に増え、素のターミナルを混ぜた並べ替えは inactive の位置を保ちつつ session 順を永続化する", async () => {
  const { sessions, topics, terminalRuntimes, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);
  const listTabs = async () => (await sessions.getTopicSessions(topicId)).tabRuntimeIds;
  const firstRun = await sessions.createTopicSession(topicId, "claude");
  await resolveSessionId("claude-session");
  const middleRun = await sessions.createTopicSession(topicId, "devin");
  await resolveSessionId("devin-session");
  terminalRuntimes.exit(middleRun.terminalRuntimeId);
  const { terminalRuntimeId } = await sessions.openTopicTerminal(topicId);
  const secondRun = await sessions.createTopicSession(topicId, "codex");
  await resolveSessionId("codex-session");
  const [first, middle, second] = storedSessions(topics, topicId).map(
    (session) => session.sessionId,
  );
  assert.deepEqual(await listTabs(), [
    firstRun.terminalRuntimeId,
    terminalRuntimeId,
    secondRun.terminalRuntimeId,
  ]);

  await sessions.reorderTopicTabs(topicId, [
    terminalRuntimeId,
    secondRun.terminalRuntimeId,
    firstRun.terminalRuntimeId,
  ]);
  assert.deepEqual(await listTabs(), [
    terminalRuntimeId,
    secondRun.terminalRuntimeId,
    firstRun.terminalRuntimeId,
  ]);
  assert.deepEqual(
    storedSessions(topics, topicId).map((session) => session.sessionId),
    [second, middle, first],
  );

  // 既に終わったターミナルを含む並びは受け付けない。
  terminalRuntimes.exit(terminalRuntimeId);
  await sessions.reorderTopicTabs(topicId, [
    terminalRuntimeId,
    firstRun.terminalRuntimeId,
    secondRun.terminalRuntimeId,
  ]);
  assert.deepEqual(await listTabs(), [secondRun.terminalRuntimeId, firstRun.terminalRuntimeId]);

  // inactive を resume すると新しい PTY としてタブの末尾に開き、Home のセッション順は元の位置を保つ。
  const resumed = await sessions.resumeTopicSession(topicId, middle);
  assert.ok(resumed.ok);
  assert.deepEqual(await listTabs(), [
    secondRun.terminalRuntimeId,
    firstRun.terminalRuntimeId,
    resumed.data.terminalRuntimeId,
  ]);
  assert.deepEqual(
    storedSessions(topics, topicId).map((session) => session.sessionId),
    [second, middle, first],
  );
});

test("素のターミナルを先に開いてから AI セッションを足しても開いた順を保つ", async () => {
  const { sessions, topics, resolveSessionId } = createHarness();
  const topicId = await createTopic(topics);

  const firstTerminal = await sessions.openTopicTerminal(topicId);
  const sessionRun = await sessions.createTopicSession(topicId, "claude");
  await resolveSessionId("claude-session");
  const secondTerminal = await sessions.openTopicTerminal(topicId);

  assert.deepEqual((await sessions.getTopicSessions(topicId)).tabRuntimeIds, [
    firstTerminal.terminalRuntimeId,
    sessionRun.terminalRuntimeId,
    secondTerminal.terminalRuntimeId,
  ]);
});

test("topic を閉じると、その topic の session と素のターミナルの runtime だけを止める", async () => {
  const { sessions, topics, terminalRuntimes } = createHarness();
  const closingTopicId = await createTopic(topics, "Closing");
  const keptTopicId = await createTopic(topics, "Kept");
  await sessions.createTopicSession(closingTopicId, "claude");
  await sessions.createTopicSession(keptTopicId, "claude");
  await sessions.openTopicTerminal(closingTopicId);
  await sessions.openTopicTerminal(keptTopicId);

  await topics.closeTopic(closingTopicId);

  assert.deepEqual(terminalRuntimes.killed, ["runtime-1", "runtime-3"]);
  assert.equal(topics.findTopic(closingTopicId), null);
});

const restartResumeFilePath = () => path.join(yuruHome, "restart-resume-sessions.json");

test("saveActiveSessionsForRestart は全 topic の稼働中かつ ID 確定済みの session だけを記録し、resumeRestartSessions で再開して記録を消す", async () => {
  const first = createHarness();
  const topicA = await createTopic(first.topics, "Topic A");
  const topicB = await createTopic(first.topics, "Topic B");
  await first.sessions.createTopicSession(topicA, "claude");
  await first.resolveSessionId("claude-a-active");
  await first.sessions.createTopicSession(topicA, "codex");
  await first.resolveSessionId("codex-a-inactive");
  await first.sessions.createTopicSession(topicB, "codex");
  await first.resolveSessionId("codex-b-active");
  await first.sessions.createTopicSession(topicA, "devin");
  await first.sessions.openTopicTerminal(topicA);
  first.terminalRuntimes.exit("runtime-2");

  first.sessions.saveActiveSessionsForRestart();
  assert.equal(fs.existsSync(restartResumeFilePath()), true);

  const second = createHarness();
  await second.sessions.resumeRestartSessions();

  assert.equal(fs.existsSync(restartResumeFilePath()), false);
  assert.deepEqual(
    second.terminalRuntimes.started.map((runtime) => runtime.request.startupCommand?.args),
    [
      ["--resume", "claude-a-active"],
      ["--resume", "codex-b-active"],
    ],
  );
  assert.deepEqual(new Set(second.changedTopics), new Set([topicA, topicB]));

  // 1 回消費された後は再呼び出ししても再開しない。
  await second.sessions.resumeRestartSessions();
  assert.equal(second.terminalRuntimes.started.length, 2);
});

test("saveActiveSessionsForRestart は稼働中の session が無ければ古い記録ファイルを消す", async () => {
  const { sessions } = createHarness();
  fs.mkdirSync(yuruHome, { recursive: true });
  fs.writeFileSync(
    restartResumeFilePath(),
    JSON.stringify({ savedAt: Date.now(), sessions: [{ topicId: "t", sessionId: "s" }] }),
  );

  sessions.saveActiveSessionsForRestart();

  assert.equal(fs.existsSync(restartResumeFilePath()), false);
});

test("resumeRestartSessions は記録ファイルが無ければ何もしない", async () => {
  const { sessions, terminalRuntimes, errors } = createHarness();

  await sessions.resumeRestartSessions();

  assert.equal(terminalRuntimes.started.length, 0);
  assert.equal(errors.listErrorNotices().length, 0);
});

test("resumeRestartSessions は有効期限の境界（5 分ちょうどは再開、5 分超・未来時刻は無視して削除）を守る", async () => {
  const setup = createHarness();
  const topicId = await createTopic(setup.topics, "Topic");
  await setup.sessions.createTopicSession(topicId, "claude");
  await setup.resolveSessionId("claude-1");
  const [{ sessionId }] = storedSessions(setup.topics, topicId);

  const now = 1_700_000_000_000;
  vi.spyOn(Date, "now").mockReturnValue(now);

  // 5 分超は期限切れで再開せず削除。
  fs.writeFileSync(
    restartResumeFilePath(),
    JSON.stringify({ savedAt: now - 5 * 60 * 1000 - 1, sessions: [{ topicId, sessionId }] }),
  );
  const expiredHarness = createHarness();
  await expiredHarness.sessions.resumeRestartSessions();
  assert.equal(expiredHarness.terminalRuntimes.started.length, 0);
  assert.equal(fs.existsSync(restartResumeFilePath()), false);
  assert.equal(expiredHarness.errors.listErrorNotices().length, 0);

  // 未来時刻は不正として再開せず削除し警告を残す。
  fs.writeFileSync(
    restartResumeFilePath(),
    JSON.stringify({ savedAt: now + 1, sessions: [{ topicId, sessionId }] }),
  );
  const futureHarness = createHarness();
  await futureHarness.sessions.resumeRestartSessions();
  assert.equal(futureHarness.terminalRuntimes.started.length, 0);
  assert.equal(fs.existsSync(restartResumeFilePath()), false);
  assert.deepEqual(
    futureHarness.errors.listErrorNotices().map((notice) => notice.severity),
    ["warning"],
  );

  // 5 分ちょうどは有効として再開する。
  fs.writeFileSync(
    restartResumeFilePath(),
    JSON.stringify({ savedAt: now - 5 * 60 * 1000, sessions: [{ topicId, sessionId }] }),
  );
  const boundaryHarness = createHarness();
  await boundaryHarness.sessions.resumeRestartSessions();
  assert.equal(boundaryHarness.terminalRuntimes.started.length, 1);
  assert.equal(fs.existsSync(restartResumeFilePath()), false);

  // 経過 0ms も有効として再開する。
  fs.writeFileSync(
    restartResumeFilePath(),
    JSON.stringify({ savedAt: now, sessions: [{ topicId, sessionId }] }),
  );
  const immediateHarness = createHarness();
  await immediateHarness.sessions.resumeRestartSessions();
  assert.equal(immediateHarness.terminalRuntimes.started.length, 1);
  assert.equal(fs.existsSync(restartResumeFilePath()), false);
});

test("resumeRestartSessions は壊れた記録や不正な形式のファイルを消して警告を残し起動を妨げない", async () => {
  fs.mkdirSync(yuruHome, { recursive: true });
  for (const content of [
    "{broken json",
    "",
    JSON.stringify({ savedAt: Date.now(), sessions: [{ topicId: "", sessionId: "s" }] }),
    JSON.stringify({ savedAt: 0, sessions: [{ topicId: "t", sessionId: "s" }] }),
    JSON.stringify({ savedAt: -1, sessions: [{ topicId: "t", sessionId: "s" }] }),
  ]) {
    fs.writeFileSync(restartResumeFilePath(), content);
    const harness = createHarness();
    await harness.sessions.resumeRestartSessions();
    assert.equal(fs.existsSync(restartResumeFilePath()), false);
    assert.equal(harness.terminalRuntimes.started.length, 0);
    assert.deepEqual(
      harness.errors.listErrorNotices().map((notice) => notice.severity),
      ["warning"],
    );
  }

  // 空配列は警告なしで削除する。
  fs.writeFileSync(restartResumeFilePath(), JSON.stringify({ savedAt: Date.now(), sessions: [] }));
  const emptyHarness = createHarness();
  await emptyHarness.sessions.resumeRestartSessions();
  assert.equal(fs.existsSync(restartResumeFilePath()), false);
  assert.equal(emptyHarness.terminalRuntimes.started.length, 0);
  assert.equal(emptyHarness.errors.listErrorNotices().length, 0);
});

test("resumeRestartSessions は重複指定や既に起動中・起動済みの session を二重起動しない", async () => {
  const setup = createHarness();
  const topicId = await createTopic(setup.topics, "Topic");
  await setup.sessions.createTopicSession(topicId, "claude");
  await setup.resolveSessionId("claude-1");
  await setup.sessions.createTopicSession(topicId, "codex");
  await setup.resolveSessionId("codex-1");
  const [first, second] = storedSessions(setup.topics, topicId);

  fs.writeFileSync(
    restartResumeFilePath(),
    JSON.stringify({
      savedAt: Date.now(),
      sessions: [
        { topicId, sessionId: first.sessionId },
        { topicId, sessionId: first.sessionId },
        { topicId, sessionId: second.sessionId },
      ],
    }),
  );

  const restarted = createHarness();
  let releaseSecondCheck: (() => void) | undefined;
  vi.spyOn(restarted.agents.getAgent("codex"), "hasStoredSession").mockImplementation(
    () =>
      new Promise<boolean>((resolve) => {
        releaseSecondCheck = () => resolve(true);
      }),
  );
  // first は先に起動済み、second は手動 resume が進行中の状態で自動 resume を走らせる。
  await restarted.sessions.resumeTopicSession(topicId, first.sessionId);
  const manualSecond = restarted.sessions.resumeTopicSession(topicId, second.sessionId);

  const autoResume = restarted.sessions.resumeRestartSessions();
  assert.ok(typeof releaseSecondCheck === "function");
  (releaseSecondCheck as () => void)();
  await Promise.all([manualSecond, autoResume]);

  assert.equal(restarted.terminalRuntimes.started.length, 2);
  assert.equal(restarted.errors.listErrorNotices().length, 0);
});

test("resumeRestartSessions は一部が失敗しても残りを再開し、履歴消失 session を外して警告を残す", async () => {
  const setup = createHarness();
  const topicId = await createTopic(setup.topics, "Topic");
  await setup.sessions.createTopicSession(topicId, "claude");
  await setup.resolveSessionId("claude-missing-history");
  await setup.sessions.createTopicSession(topicId, "codex");
  await setup.resolveSessionId("codex-launch-fails");
  await setup.sessions.createTopicSession(topicId, "devin");
  await setup.resolveSessionId("devin-ok");
  const [missingHistory, launchFails, okSession] = storedSessions(setup.topics, topicId);

  fs.writeFileSync(
    restartResumeFilePath(),
    JSON.stringify({
      savedAt: Date.now(),
      sessions: [
        { topicId: "deleted-topic", sessionId: "deleted-session" },
        { topicId, sessionId: missingHistory.sessionId },
        { topicId, sessionId: launchFails.sessionId },
        { topicId, sessionId: okSession.sessionId },
      ],
    }),
  );

  const restarted = createHarness();
  vi.spyOn(restarted.agents.getAgent("claude"), "hasStoredSession").mockResolvedValue(false);
  vi.spyOn(restarted.agents.getAgent("codex"), "createResumeLaunch").mockRejectedValue(
    new Error("codex launch failed"),
  );

  await restarted.sessions.resumeRestartSessions();

  assert.deepEqual(
    restarted.terminalRuntimes.started.map((runtime) => runtime.request.startupCommand?.args),
    [["--resume", "devin-ok"]],
  );
  assert.deepEqual(
    storedSessions(restarted.topics, topicId).map((session) => session.sessionId),
    [launchFails.sessionId, okSession.sessionId],
  );
  const notices = restarted.errors.listErrorNotices();
  assert.equal(
    notices.reduce((sum, notice) => sum + notice.count, 0),
    3,
  );
  assert.ok(notices.every((notice) => notice.severity === "warning"));
});
