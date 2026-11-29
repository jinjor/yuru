import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

import {
  hasLiveProcessInWorktree,
  listLiveProcessesInWorktree,
} from "../../../../src/main/features/worktrees/process-check.ts";
import { isPathWithin } from "../../../../src/main/worktree-identity.ts";

// repo と、その中の worktree (task-a) と、名前が前方一致するだけの別の worktree (task-ab)。
// lsof は実際のパスを返すので、一時ディレクトリも実際のパスにそろえる (macOS の /var は symlink)。
function createWorktrees(t: TestContext) {
  const repoPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-process-check-")));
  t.onTestFinished(() => fs.rmSync(repoPath, { recursive: true, force: true }));
  const worktreePath = path.join(repoPath, "task-a");
  const otherWorktreePath = path.join(repoPath, "task-ab");
  fs.mkdirSync(path.join(worktreePath, "src"), { recursive: true });
  fs.mkdirSync(otherWorktreePath);
  return { repoPath, worktreePath, otherWorktreePath };
}

// cwd で動き続けるプロセス。テストの終わりに止める。
async function startProcessIn(t: TestContext, cwd: string) {
  const child = spawn("sleep", ["30"], { cwd, stdio: "ignore" });
  t.onTestFinished(() => {
    child.kill();
  });
  await once(child, "spawn");
  return child;
}

test("worktree の中を cwd にして動いているプロセスを見つける", async (t) => {
  const { repoPath, worktreePath } = createWorktrees(t);
  const child = await startProcessIn(t, path.join(worktreePath, "src"));

  assert.equal(await hasLiveProcessInWorktree(worktreePath, repoPath), true);
  const processes = await listLiveProcessesInWorktree(worktreePath, repoPath);
  assert.deepEqual(
    processes.filter((processInfo) => processInfo.pid === child.pid),
    [{ pid: child.pid, command: "sleep 30" }],
  );
});

test("名前が前方一致するだけの別の worktree で動いているプロセスは数えない", async (t) => {
  const { repoPath, worktreePath, otherWorktreePath } = createWorktrees(t);
  const child = await startProcessIn(t, otherWorktreePath);

  assert.equal(await hasLiveProcessInWorktree(worktreePath, repoPath), false);
  const processes = await listLiveProcessesInWorktree(worktreePath, repoPath);
  assert.equal(
    processes.some((processInfo) => processInfo.pid === child.pid),
    false,
  );
});

test("isPathWithin は同一パスと配下のみ true にする", () => {
  const worktree = "/repo/.git/worktrees/task-a";

  assert.equal(isPathWithin(worktree, worktree), true);
  assert.equal(isPathWithin(worktree, `${worktree}/src/app.ts`), true);
  // 同じ接頭辞でも別ディレクトリ (task-a と task-ab) は外
  assert.equal(isPathWithin(worktree, "/repo/.git/worktrees/task-ab"), false);
  assert.equal(isPathWithin(worktree, "/repo"), false);
  assert.equal(isPathWithin(worktree, "/other"), false);
});
