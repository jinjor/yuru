import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

import { APP_NAME, getWindowTitleForAppPath } from "../../src/main/app-title.ts";

function runGit(args: string[], cwd: string): void {
  execFileSync("git", args, {
    cwd,
    stdio: "ignore",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Yuru Test",
      GIT_AUTHOR_EMAIL: "yuru@example.test",
      GIT_COMMITTER_NAME: "Yuru Test",
      GIT_COMMITTER_EMAIL: "yuru@example.test",
    },
  });
}

// main worktree に 1 コミットあるリポジトリ。git は実際のパスを返すので、一時ディレクトリも
// 実際のパスにそろえる (macOS の /var は /private/var への symlink)。
function createRepo(t: TestContext) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-app-title-")));
  t.onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoPath = path.join(root, "yuru");
  fs.mkdirSync(repoPath);
  runGit(["init", "-b", "main"], repoPath);
  runGit(["commit", "--allow-empty", "-m", "initial"], repoPath);
  return { root, repoPath };
}

test("main worktree から起動したらアプリ名だけを返す", async (t) => {
  const { repoPath } = createRepo(t);

  assert.equal(await getWindowTitleForAppPath(repoPath), APP_NAME);
});

test("linked worktree から起動したら branch をタイトルに含める", async (t) => {
  const { repoPath } = createRepo(t);
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", "task-dir");
  runGit(["worktree", "add", "-b", "task-a", worktreePath], repoPath);

  assert.equal(await getWindowTitleForAppPath(worktreePath), `${APP_NAME} - worktree: task-a`);
});

test("detached の linked worktree から起動したら directory name をタイトルに含める", async (t) => {
  const { repoPath } = createRepo(t);
  const worktreePath = path.join(repoPath, ".yuru", "worktrees", "detached-task");
  runGit(["worktree", "add", "--detach", worktreePath], repoPath);

  assert.equal(
    await getWindowTitleForAppPath(worktreePath),
    `${APP_NAME} - worktree: detached-task`,
  );
});

test("Git repo ではない場所から起動したらアプリ名だけを返す", async (t) => {
  const { root } = createRepo(t);
  const appPath = path.join(root, "Yuru.app", "Contents", "Resources");
  fs.mkdirSync(appPath, { recursive: true });

  assert.equal(await getWindowTitleForAppPath(appPath), APP_NAME);
});
