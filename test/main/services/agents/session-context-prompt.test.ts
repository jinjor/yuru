import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, test } from "vitest";

const previousYuruHome = process.env.YURU_HOME;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-session-context-test-"));
process.env.YURU_HOME = tempDir;

const { loadSessionContextPrompt } =
  await import("../../../../src/main/services/agents/session-context-prompt.ts");

const context = {
  sessionId: "session-1",
  repoPath: "/repo",
};

// ユーザーが Yuru のホームに置いて、既定の文面を差し替えるファイル。
const customPromptPath = path.join(tempDir, "session-context-prompt.txt");

afterEach(() => fs.rmSync(customPromptPath, { force: true }));

afterAll(() => {
  if (previousYuruHome === undefined) {
    delete process.env.YURU_HOME;
  } else {
    process.env.YURU_HOME = previousYuruHome;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("default session context は専用の worktree を切るよう促し、worktree 一覧や topic 名は載せない", async () => {
  const prompt = await loadSessionContextPrompt(context);

  assert.match(prompt, /Yuru opened this session \(Yuru session session-1\) for a topic\./);
  assert.match(prompt, /create a dedicated worktree with `git worktree add`/);
  assert.match(prompt, /\.yuru\/worktrees\/<branch-name>/);
  assert.doesNotMatch(prompt, /for the topic/);
  assert.doesNotMatch(prompt, /Worktrees linked to this topic/);
  assert.doesNotMatch(prompt, /as the working directory for this task/);
});

test("default session context は GitHub Issue / PR の表記を指示する", async () => {
  const prompt = await loadSessionContextPrompt(context);

  assert.match(prompt, /use either its full URL or `#123` for this repository/);
  assert.match(prompt, /`owner\/repository#123` for another repository/);
});

// プロンプトを user message として記録する provider (devin, antigravity) は、
// Yuru の session ID で、起動した session を見つけている。
// テンプレートの変更で欠けると、その検出経路が静かに壊れる。
test("default session context は Yuru の session ID を含む", async () => {
  const prompt = await loadSessionContextPrompt(context);

  assert.ok(prompt.includes("session-1"));
});

test("GitHub Issue / PR の表記は custom session context にも付加する", async () => {
  fs.writeFileSync(customPromptPath, "Custom context for {sessionId} at {repoPath}.\n");

  assert.equal(
    await loadSessionContextPrompt(context),
    "Custom context for session-1 at /repo. When referring to a GitHub issue or pull request, use either its full URL or `#123` for this repository and `owner/repository#123` for another repository.",
  );
});
