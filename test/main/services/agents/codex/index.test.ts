import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";

const previousHome = process.env.HOME;
const previousYuruHome = process.env.YURU_HOME;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-codex-agent-test-"));
process.env.HOME = tempDir;
process.env.YURU_HOME = path.join(tempDir, ".yuru");

const codexDir = path.join(tempDir, ".codex");
const project = path.join(tempDir, "missing-worktree");
const sessionId = "019e5862-8776-7723-8de9-3460e9600119";

function jsonl(...entries: unknown[]): string {
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

// Codex は session ID に埋め込まれた時刻の日付のディレクトリに、session のログを置く。
function sessionFilePath(id: string): string {
  const date = new Date(Number.parseInt(id.replace(/-/g, "").slice(0, 12), 16));
  const pad = (value: number) => String(value).padStart(2, "0");
  const [year, month, day] = [
    String(date.getFullYear()),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ];
  const time = `${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
  return path.join(
    codexDir,
    "sessions",
    year,
    month,
    day,
    `rollout-${year}-${month}-${day}T${time}-${id}.jsonl`,
  );
}

function assistantMessage(timestamp: string, text: string) {
  return {
    type: "response_item",
    timestamp,
    payload: { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
  };
}

const sessionFile = sessionFilePath(sessionId);
fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
fs.writeFileSync(
  sessionFile,
  jsonl(
    {
      type: "session_meta",
      timestamp: "2026-05-24T00:00:00.000Z",
      payload: { id: sessionId, cwd: project },
    },
    assistantMessage("2026-05-24T00:00:01.000Z", "old codex assistant message"),
    assistantMessage("2026-05-24T00:00:02.000Z", "new codex assistant message"),
  ),
);
fs.writeFileSync(
  path.join(codexDir, "history.jsonl"),
  jsonl(
    { session_id: sessionId, text: "history should not be used", ts: 1 },
    { session_id: "codex-2", text: "other codex message", ts: 3 },
  ),
);

const { agent: codexAgent } =
  await import("../../../../../src/main/services/agents/codex/index.ts");
const { loadSessionContextPrompt } =
  await import("../../../../../src/main/services/agents/session-context-prompt.ts");

const TERMINAL_TITLE_CONFIG =
  'tui.terminal_title=["status","activity","thread-name","project-name"]';

afterAll(() => {
  if (previousHome === undefined) {
    delete process.env.HOME;
  } else {
    process.env.HOME = previousHome;
  }
  if (previousYuruHome === undefined) {
    delete process.env.YURU_HOME;
  } else {
    process.env.YURU_HOME = previousYuruHome;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function loadLastMessage(agentSessionId: string): Promise<string | null> {
  return (await codexAgent.loadStoredSessionPreview(agentSessionId))?.lastMessage ?? null;
}

function detect(title: string) {
  return codexAgent.detectActivityState?.(title, () => "");
}

function sessionContext(repoPath: string, extra: { initialPrompt?: string; model?: string } = {}) {
  return {
    sessionId: "session-1",
    repoPath,
    topicName: "Fix CI",
    worktrees: [{ label: "main", worktreePath: repoPath, branch: "main" }],
    focusWorktreePath: null,
    ...extra,
  };
}

test("loadStoredSessionPreview は指定 session のログだけを読み、追記にも追従する", async () => {
  assert.equal(await loadLastMessage(sessionId), "new codex assistant message");
  assert.equal(await loadLastMessage("missing"), null);

  fs.appendFileSync(
    sessionFile,
    jsonl(assistantMessage("2026-05-24T00:00:03.000Z", "appended codex assistant message")),
  );
  assert.equal(await loadLastMessage(sessionId), "appended codex assistant message");
});

test("Action Required の terminal title を入力待ちとみなす", () => {
  assert.equal(detect("[ ! ] Action Required | codex-permission-dot"), "waiting");
  assert.equal(detect("[ . ] Action Required | codex-permission-dot"), "waiting");
  assert.equal(detect("[ ! ] Action Required"), "waiting");
  assert.equal(detect("codex-permission-dot"), null);
  assert.equal(detect("⠹ codex-permission-dot"), null);
});

test("Ready と実行中の terminal title を区別する", () => {
  for (const title of ["Ready", "Ready | task", "Ready | Working on task"]) {
    assert.equal(detect(title), "waiting");
  }
  for (const status of ["Starting", "Working", "Thinking", "Waiting"]) {
    assert.equal(detect(status), "working");
    assert.equal(detect(`${status} ⠹ | task`), "working");
  }
  for (const title of ["", "Unrecognized | task", "Ready-made"]) {
    assert.equal(detect(title), null);
  }
});

test("resume は session の記録場所 (target.cwd) で起動する", async () => {
  const worktreePath = path.join(tempDir, "repo", ".yuru", "worktrees", "task-a");

  assert.deepEqual(
    await codexAgent.createResumeLaunch({
      provider: "codex",
      agentSessionId: "codex-resume",
      cwd: worktreePath,
    }),
    {
      cwd: worktreePath,
      args: ["resume", "--all", "codex-resume", "-c", TERMINAL_TITLE_CONFIG],
    },
  );
});

test("新しい session は repo のルートで起動し、session context を developer_instructions として渡す", async () => {
  const repoPath = path.join(tempDir, "launch-repo");
  const context = sessionContext(repoPath);

  const launch = await codexAgent.createSessionLaunch(context);

  assert.equal(launch.cwd, repoPath);
  assert.deepEqual(launch.args, [
    "-c",
    `developer_instructions=${JSON.stringify(await loadSessionContextPrompt(context))}`,
    "-c",
    TERMINAL_TITLE_CONFIG,
  ]);
});

test("新しい session は model を指定し、最初の依頼を -- の後ろに渡す", async () => {
  const repoPath = path.join(tempDir, "launch-with-prompt-repo");
  const initialPrompt =
    'Review the parent result, then implement step 3.\nSay "done" when finished.';
  const context = sessionContext(repoPath, { initialPrompt, model: "selected-model" });

  const launch = await codexAgent.createSessionLaunch(context);

  assert.deepEqual(launch.args, [
    "--model",
    "selected-model",
    "-c",
    `developer_instructions=${JSON.stringify(await loadSessionContextPrompt(context))}`,
    "-c",
    TERMINAL_TITLE_CONFIG,
    "--",
    initialPrompt,
  ]);
});

test("オプションやコマンド名に見える最初の依頼も、ユーザーメッセージとして渡す", async () => {
  const repoPath = path.join(tempDir, "launch-with-control-like-prompt-repo");

  for (const initialPrompt of ["--dangerously-bypass-approvals-and-sandbox", "help", "logout"]) {
    const launch = await codexAgent.createSessionLaunch(
      sessionContext(repoPath, { initialPrompt }),
    );
    assert.deepEqual(launch.args.slice(-2), ["--", initialPrompt]);
  }
});
