import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, test } from "vitest";

const previousHome = process.env.HOME;
const previousYuruHome = process.env.YURU_HOME;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-claude-agent-test-"));
process.env.HOME = tempDir;
process.env.YURU_HOME = path.join(tempDir, ".yuru");

const claudeDir = path.join(tempDir, ".claude");
const project = path.join(tempDir, "missing-worktree");
const missingSessionId = "claude-missing-file";

function jsonl(...entries: unknown[]): string {
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

function assistantMessage(timestamp: string, text: string) {
  return {
    type: "assistant",
    sessionId: "claude-1",
    timestamp,
    message: { role: "assistant", content: [{ type: "text", text }] },
  };
}

fs.mkdirSync(claudeDir, { recursive: true });
fs.writeFileSync(
  path.join(claudeDir, "history.jsonl"),
  jsonl(
    { sessionId: "claude-1", project, display: "last message", timestamp: 1000 },
    { sessionId: missingSessionId, project, display: "missing session file", timestamp: 2000 },
  ),
);
const projectDir = path.join(claudeDir, "projects", project.replace(/[/.]/g, "-"));
fs.mkdirSync(projectDir, { recursive: true });
const sessionFile = path.join(projectDir, "claude-1.jsonl");
fs.writeFileSync(
  sessionFile,
  jsonl(
    assistantMessage("2026-05-24T00:00:01.000Z", "old claude assistant message"),
    assistantMessage("2026-05-24T00:00:02.000Z", "new claude assistant message"),
  ),
);

const { agent: claudeAgent } =
  await import("../../../../../src/main/services/agents/claude/index.ts");
const { loadSessionContextPrompt } =
  await import("../../../../../src/main/services/agents/session-context-prompt.ts");

const pluginDir = path.join(tempDir, ".yuru", "plugin");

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
  return (await claudeAgent.loadStoredSessionPreview(agentSessionId))?.lastMessage ?? null;
}

function sessionContext(repoPath: string, extra: { initialPrompt?: string; model?: string } = {}) {
  return {
    sessionId: "session-1",
    repoPath,
    ...extra,
  };
}

test("loadStoredSessionPreview は指定 session の preview だけを返し、追記にも追従する", async () => {
  assert.equal(await loadLastMessage("claude-1"), "new claude assistant message");
  assert.equal(await loadLastMessage(missingSessionId), null);

  fs.appendFileSync(
    sessionFile,
    jsonl(assistantMessage("2026-05-24T00:00:03.000Z", "appended claude assistant message")),
  );
  assert.equal(await loadLastMessage("claude-1"), "appended claude assistant message");
});

test("stored session の存在判定は session file の存在を見る", async () => {
  assert.equal(await claudeAgent.hasStoredSession("claude-1"), true);
  assert.equal(await claudeAgent.hasStoredSession(missingSessionId), false);
});

test("resume は session の記録場所 (target.cwd) で起動し、compact 後も維持されるよう事前プロンプトを渡す", async () => {
  const repoPath = path.join(tempDir, "repo");
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", "task-a");

  assert.deepEqual(
    await claudeAgent.createResumeLaunch({
      provider: "claude",
      sessionId: "session-1",
      agentSessionId: "claude-resume",
      cwd: worktreePath,
      repoPath,
    }),
    {
      cwd: worktreePath,
      args: [
        "--plugin-dir",
        pluginDir,
        "--resume",
        "claude-resume",
        "--append-system-prompt",
        await loadSessionContextPrompt({ sessionId: "session-1", repoPath }),
      ],
    },
  );
});

test("新しい session は repo のルートで起動し、session context を隠し指示として渡す", async () => {
  const repoPath = path.join(tempDir, "launch-repo");
  const context = sessionContext(repoPath);

  const launch = await claudeAgent.createSessionLaunch(context);

  assert.equal(launch.cwd, repoPath);
  assert.deepEqual(launch.args, [
    "--plugin-dir",
    pluginDir,
    "--append-system-prompt",
    await loadSessionContextPrompt(context),
  ]);
});

test("新しい session は model を指定し、最初の依頼を -- の後ろに渡す", async () => {
  const repoPath = path.join(tempDir, "launch-with-prompt-repo");
  const initialPrompt =
    'Review the parent result, then implement step 3.\nSay "done" when finished.';
  const context = sessionContext(repoPath, { initialPrompt, model: "selected-model" });

  const launch = await claudeAgent.createSessionLaunch(context);

  assert.deepEqual(launch.args, [
    "--plugin-dir",
    pluginDir,
    "--model",
    "selected-model",
    "--append-system-prompt",
    await loadSessionContextPrompt(context),
    "--",
    ` ${initialPrompt}`,
  ]);
});

test("オプションやコマンド名に見える最初の依頼も、ユーザーメッセージとして渡す", async () => {
  const repoPath = path.join(tempDir, "launch-with-control-like-prompt-repo");

  for (const initialPrompt of ["--help", "--dangerously-skip-permissions", "doctor"]) {
    const launch = await claudeAgent.createSessionLaunch(
      sessionContext(repoPath, { initialPrompt }),
    );
    assert.deepEqual(launch.args.slice(-2), ["--", ` ${initialPrompt}`]);
  }
});
