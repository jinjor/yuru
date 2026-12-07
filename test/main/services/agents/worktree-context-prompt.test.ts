import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, test } from "vitest";

const previousYuruHome = process.env.YURU_HOME;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-worktree-context-test-"));
process.env.YURU_HOME = tempDir;

const { loadWorktreeContextPrompt } =
  await import("../../../../src/main/services/agents/worktree-context-prompt.ts");

const context = {
  branchName: "feature-link",
  repoPath: "/repo",
  worktreeName: "feature-link",
  worktreePath: "/repo/.yuru/worktrees/feature-link",
};

// ユーザーが Yuru のホームに置いて、既定の文面を差し替えるファイル。
const customPromptPath = path.join(tempDir, "worktree-context-prompt.txt");

afterEach(() => fs.rmSync(customPromptPath, { force: true }));

afterAll(() => {
  if (previousYuruHome === undefined) {
    delete process.env.YURU_HOME;
  } else {
    process.env.YURU_HOME = previousYuruHome;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test("default worktree context は GitHub Issue / PR の表記を指示する", async () => {
  const prompt = await loadWorktreeContextPrompt(context);

  assert.match(prompt, /Use \/repo\/\.yuru\/worktrees\/feature-link as the working directory/);
  assert.match(prompt, /use either its full URL or `#123` for this repository/);
  assert.match(prompt, /`owner\/repository#123` for another repository/);
});

// プロンプトを user message として記録する provider (devin, antigravity) は、
// マーカーと worktree path の言及で session を worktree に紐づけている。
// テンプレートの変更でどちらかが欠けると、その検出経路が静かに壊れる。
test("default worktree context は検出に使うマーカーと worktree path を含む", async () => {
  const prompt = await loadWorktreeContextPrompt(context);

  assert.ok(prompt.includes("Yuru opened this session for the task worktree"));
  assert.ok(prompt.includes("/repo/.yuru/worktrees/feature-link"));
});

test("GitHub Issue / PR の表記は custom worktree context にも付加する", async () => {
  fs.writeFileSync(customPromptPath, "Custom context for {branchName}.\n");

  assert.equal(
    await loadWorktreeContextPrompt(context),
    "Custom context for feature-link. When referring to a GitHub issue or pull request, use either its full URL or `#123` for this repository and `owner/repository#123` for another repository.",
  );
});
