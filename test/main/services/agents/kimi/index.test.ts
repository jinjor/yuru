import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";
import { setTimeout } from "node:timers/promises";

const previousHome = process.env.HOME;
const previousKimiCodeHome = process.env.KIMI_CODE_HOME;
const previousSessionsDb = process.env.CHISEL_SESSION_DB;
const previousAntigravityAppDataDir = process.env.ANTIGRAVITY_APP_DATA_DIR;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-kimi-test-"));
process.env.HOME = tempDir;
const kimiDir = path.join(tempDir, ".kimi-code");
process.env.KIMI_CODE_HOME = kimiDir;
// 実環境の devin / antigravity store を拾わないよう、存在しない場所を指させる
process.env.CHISEL_SESSION_DB = path.join(tempDir, "devin-sessions.db");
process.env.ANTIGRAVITY_APP_DATA_DIR = path.join(tempDir, ".gemini", "antigravity-cli");

const { agent: kimiAgent } = await import("../../../../../src/main/services/agents/kimi/index.ts");
const { fakeStartedAgent, fakeAgentTerminal } = await import("../fake-started-agent.ts");
const { loadWorktreeContextPrompt } =
  await import("../../../../../src/main/services/agents/worktree-context-prompt.ts");
const { loadSuggestedWorktreeSessions } =
  await import("../../../../../src/main/services/sessions/suggested.ts");
const { Agents } = await import("../../../../../src/main/services/agents/agents.ts");
const agents = new Agents();

afterAll(() => {
  if (previousHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = previousHome;
  }
  if (previousKimiCodeHome === undefined) {
    delete process.env.KIMI_CODE_HOME;
  } else {
    process.env.KIMI_CODE_HOME = previousKimiCodeHome;
  }
  if (previousSessionsDb === undefined) {
    delete process.env.CHISEL_SESSION_DB;
  } else {
    process.env.CHISEL_SESSION_DB = previousSessionsDb;
  }
  if (previousAntigravityAppDataDir === undefined) {
    delete process.env.ANTIGRAVITY_APP_DATA_DIR;
  } else {
    process.env.ANTIGRAVITY_APP_DATA_DIR = previousAntigravityAppDataDir;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeKimiSession({
  sessionId,
  workDir,
  state,
  wireMessages,
}: {
  sessionId: string;
  workDir: string;
  state?: unknown;
  wireMessages?: unknown[];
}): void {
  const sessionDir = path.join(kimiDir, "sessions", "wd_fixture_000000000000", sessionId);
  fs.mkdirSync(path.join(sessionDir, "agents", "main"), { recursive: true });
  fs.appendFileSync(
    path.join(kimiDir, "session_index.jsonl"),
    `${JSON.stringify({ sessionId, sessionDir, workDir })}\n`,
  );
  if (state) {
    fs.writeFileSync(path.join(sessionDir, "state.json"), JSON.stringify(state));
  }
  if (wireMessages) {
    fs.writeFileSync(kimiWireLogPath(sessionId), toWireLines(wireMessages));
  }
}

function kimiWireLogPath(sessionId: string): string {
  return path.join(
    kimiDir,
    "sessions",
    "wd_fixture_000000000000",
    sessionId,
    "agents",
    "main",
    "wire.jsonl",
  );
}

function toWireLines(wireMessages: unknown[]): string {
  return `${wireMessages.map((message) => JSON.stringify(message)).join("\n")}\n`;
}

function appendKimiUserMessage(sessionId: string, content: string): void {
  fs.appendFileSync(
    kimiWireLogPath(sessionId),
    toWireLines([
      {
        type: "context.append_message",
        message: { role: "user", content, origin: { kind: "user" } },
      },
    ]),
  );
}

// workDir (repo root) で起動する、その下の worktree の起動に渡す情報。
function worktreeContext(workDir: string) {
  return {
    repoPath: workDir,
    worktreePath: path.join(workDir, ".yuru", "worktrees", "task"),
    worktreeName: "task",
    branchName: "task",
  };
}

// このテストは fixture を書く他のテストより先に実行される必要がある
// (kimi store が存在しない状態を検証するため)。
test("kimi store が無くても空を返し他 provider の一覧を壊さない", async () => {
  assert.deepEqual(await kimiAgent.loadStoredSessions(), []);
  assert.equal(await kimiAgent.loadStoredSessionPreview("missing"), null);
  assert.equal(await kimiAgent.hasStoredSession("missing"), false);
  assert.deepEqual(await kimiAgent.loadWorktreeSessionHints(["/nowhere"]), []);

  const suggestions = await loadSuggestedWorktreeSessions(agents, ["/nowhere"]);
  assert.equal(suggestions.size, 0);
});

// trust / login の画面は答えるまで出たままになるので、入力準備待ちに期限はない。
test("Kimi 初期化は入力可能になるまで何も書き込まず、待ち続ける", async () => {
  const workDir = path.join(tempDir, "trust-prompt");
  fs.mkdirSync(workDir);
  const writes: string[] = [];
  const terminal = fakeAgentTerminal({
    write(data: string) {
      writes.push(data);
    },
    async serializeScreen() {
      return "Trust this folder?";
    },
  });
  const launch = await kimiAgent.createWorktreeLaunch(worktreeContext(workDir));

  const settled = await Promise.race([
    launch.waitForSessionId(fakeStartedAgent({ terminal })).then(
      () => "resolved",
      () => "rejected",
    ),
    setTimeout(2_000, "still waiting"),
  ]);

  assert.equal(settled, "still waiting");
  assert.deepEqual(writes, []);
  // 待ちを終わらせるのは process の終了だけ。
  terminal.exited = true;
});

test("Kimi 初期化は入力準備後に context を一度送り、その記録を確認して ID を返す", async () => {
  const workDir = path.join(tempDir, "startup");
  fs.mkdirSync(workDir);
  const context = worktreeContext(workDir);
  const initialInput = await loadWorktreeContextPrompt(context);
  const launch = await kimiAgent.createWorktreeLaunch(context);
  const screens = ["Trust this folder?", "No session yet"];
  let reads = 0;
  const writes: string[] = [];

  const sessionId = await launch.waitForSessionId(
    fakeStartedAgent({
      terminal: fakeAgentTerminal({
        write(data: string) {
          assert.equal(reads, 2, "trust prompt 中には書き込まない");
          writes.push(data);
          if (data === "\r") {
            writeKimiSession({ sessionId: "session_startup", workDir, wireMessages: [] });
            // index は user message が保存されるより先に現れることがある。
            setTimeout(100).then(() => appendKimiUserMessage("session_startup", initialInput));
          }
        },
        async serializeScreen() {
          return screens[Math.min(reads++, screens.length - 1)];
        },
      }),
    }),
  );

  assert.equal(sessionId, "session_startup");
  assert.equal(await kimiAgent.hasRecordedInitialInput?.(sessionId, initialInput), true);
  assert.deepEqual(writes, [`\u001b[200~${initialInput}\u001b[201~`, "\r"]);
});

// 同じ repo の別 worktree はどちらも repo root で Kimi を起動するため、workDir だけでは
// 自分の session を選べない。送った context が記録されているかで見分ける。
test("Kimi 初期化は同じ workDir に他の新規 session があっても自分の session を返す", async () => {
  const workDir = path.join(tempDir, "concurrent");
  fs.mkdirSync(workDir);
  const context = worktreeContext(workDir);
  const initialInput = await loadWorktreeContextPrompt(context);
  const launch = await kimiAgent.createWorktreeLaunch(context);
  // 同時に走る別の起動が、この起動の後で、先に session を作る。
  writeKimiSession({
    sessionId: "session_other_launch",
    workDir,
    wireMessages: [
      {
        type: "context.append_message",
        message: {
          role: "user",
          content: "Yuru startup context for the first worktree",
          origin: { kind: "user" },
        },
      },
    ],
  });

  const sessionId = await launch.waitForSessionId(
    fakeStartedAgent({
      terminal: fakeAgentTerminal({
        write(data: string) {
          if (data === "\r") {
            writeKimiSession({ sessionId: "session_mine", workDir, wireMessages: [] });
            appendKimiUserMessage("session_mine", initialInput);
          }
        },
        async serializeScreen() {
          return "No session yet";
        },
      }),
    }),
  );

  assert.equal(sessionId, "session_mine");
});

// 同じ worktree で前に起動した session も、同じ context を記録している。起動の前からある
// session は、この起動で作られたものではない。
test("Kimi 初期化は起動の前からある session を、同じ context を記録していても返さない", async () => {
  const workDir = path.join(tempDir, "relaunch");
  fs.mkdirSync(workDir);
  const context = worktreeContext(workDir);
  const initialInput = await loadWorktreeContextPrompt(context);
  writeKimiSession({ sessionId: "session_previous", workDir, wireMessages: [] });
  appendKimiUserMessage("session_previous", initialInput);
  const launch = await kimiAgent.createWorktreeLaunch(context);

  const sessionId = await launch.waitForSessionId(
    fakeStartedAgent({
      terminal: fakeAgentTerminal({
        write(data: string) {
          if (data === "\r") {
            writeKimiSession({ sessionId: "session_relaunched", workDir, wireMessages: [] });
            appendKimiUserMessage("session_relaunched", initialInput);
          }
        },
        async serializeScreen() {
          return "No session yet";
        },
      }),
    }),
  );

  assert.equal(sessionId, "session_relaunched");
});

test("context が記録されなければ Kimi 初期化は失敗する", { timeout: 20_000 }, async () => {
  const workDir = path.join(tempDir, "context-record");
  fs.mkdirSync(workDir);
  const writes: string[] = [];
  const launch = await kimiAgent.createWorktreeLaunch(worktreeContext(workDir));

  await assert.rejects(
    launch.waitForSessionId(
      fakeStartedAgent({
        terminal: fakeAgentTerminal({
          async serializeScreen() {
            return "No session yet";
          },
          write(data: string) {
            writes.push(data);
            if (data === "\r") {
              writeKimiSession({ sessionId: "session_no_context", workDir, wireMessages: [] });
            }
          },
        }),
      }),
    ),
    { message: "Kimi did not record the worktree context sent as its first message" },
  );
  assert.equal(writes.length, 2);
});

test("workDir が一致する session をその worktree の suggested として返す", async () => {
  const repoPath = path.join(tempDir, "repo");
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", "task-a");
  fs.mkdirSync(worktreePath, { recursive: true });
  writeKimiSession({
    sessionId: "session_workdir",
    workDir: worktreePath,
    state: {
      title: "workdir session",
      lastPrompt: "last prompt",
      createdAt: "2026-05-24T00:00:00.000Z",
      updatedAt: "2026-05-24T00:00:01.000Z",
      workDir: worktreePath,
    },
  });

  const suggestions = await loadSuggestedWorktreeSessions(agents, [repoPath, worktreePath]);

  assert.deepEqual(suggestions.get(worktreePath), [
    {
      provider: "kimi",
      agentSessionId: "session_workdir",
      cwd: worktreePath,
      timestamp: Date.parse("2026-05-24T00:00:01.000Z"),
    },
  ]);
  assert.equal(suggestions.get(repoPath), undefined);
});

test("Yuru 起動セッション (workDir = repo root) は wire.jsonl の言及から worktree を検出する", async () => {
  const repoPath = path.join(tempDir, "repo2");
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", "task-b");
  fs.mkdirSync(worktreePath, { recursive: true });
  writeKimiSession({
    sessionId: "session_injected",
    workDir: repoPath,
    state: {
      title: "injected session",
      lastPrompt: "last prompt",
      createdAt: "2026-05-24T00:00:02.000Z",
      updatedAt: "2026-05-24T00:00:03.000Z",
      workDir: repoPath,
    },
    wireMessages: [
      { type: "metadata", protocol_version: "1.4" },
      {
        type: "context.append_message",
        message: {
          role: "user",
          content:
            "Yuru opened this session for the task worktree 'task-b' on branch 'feature/task-b'. " +
            `Use ${worktreePath} as the working directory for this task.`,
        },
      },
    ],
  });

  const suggestions = await loadSuggestedWorktreeSessions(agents, [repoPath, worktreePath]);
  const expected = [
    {
      provider: "kimi",
      agentSessionId: "session_injected",
      cwd: repoPath,
      timestamp: Date.parse("2026-05-24T00:00:03.000Z"),
    },
  ];

  // 注入プロンプトの言及から task worktree に紐づく
  assert.deepEqual(suggestions.get(worktreePath), expected);
  // workDir = repo root なので main worktree にも紐づく (worktree 削除後の救済経路)
  assert.deepEqual(suggestions.get(repoPath), expected);
});

test("hasStoredSession は index の entry と sessionDir の存在を見る", async () => {
  assert.equal(await kimiAgent.hasStoredSession("session_workdir"), true);
  assert.equal(await kimiAgent.hasStoredSession("unknown"), false);
});

test("hasRecordedInitialInput は wire.jsonl に注入文が記録されたかを返す", async () => {
  const recordedPrompt = `Use ${path.join(tempDir, "repo2", ".yuru", "worktrees", "task-b")} as the working directory for this task.`;
  assert.equal(await kimiAgent.hasRecordedInitialInput?.("session_injected", recordedPrompt), true);
  assert.equal(
    await kimiAgent.hasRecordedInitialInput?.("session_injected", "not in the log"),
    false,
  );
  assert.equal(await kimiAgent.hasRecordedInitialInput?.("unknown", recordedPrompt), false);
});

test("hasRecordedInitialInput は JSON escape された注入文にも一致する", async () => {
  writeKimiSession({
    sessionId: "session_escaped",
    workDir: tempDir,
    wireMessages: [
      {
        type: "context.append_message",
        message: { role: "user", content: 'say "hi"\nnow' },
      },
    ],
  });

  assert.equal(await kimiAgent.hasRecordedInitialInput?.("session_escaped", 'say "hi"\nnow'), true);
  assert.equal(
    await kimiAgent.hasRecordedInitialInput?.("session_escaped", 'say "hi"\nnow\n'),
    true,
  );
});
