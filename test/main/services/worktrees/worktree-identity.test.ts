import assert from "node:assert/strict";
import { test } from "vitest";

const { extractRepoId, buildWorktreeId, extractWorktreePath } =
  await import("../../../../src/main/services/worktrees/worktree-identity.ts");

test("worktreeId からは repoId と正規化した worktree path を取り出せる", () => {
  const worktreeId = buildWorktreeId("repo-1", "/repo/.yuru/worktrees/task-a");

  assert.equal(extractRepoId(worktreeId), "repo-1");
  assert.equal(extractWorktreePath(worktreeId), "/repo/.yuru/worktrees/task-a");
});

test("path にコロンを含んでも repoId と worktree path を取り違えない", () => {
  const worktreeId = buildWorktreeId("repo-1", "/repo/a:b/task");

  assert.equal(extractRepoId(worktreeId), "repo-1");
  assert.equal(extractWorktreePath(worktreeId), "/repo/a:b/task");
});

test("同じ worktree を指す path なら同じ worktreeId になる", () => {
  assert.equal(
    buildWorktreeId("repo-1", "/repo/worktrees/task-a/"),
    buildWorktreeId("repo-1", "/repo/worktrees/../worktrees/task-a"),
  );
});

test("worktreeId でない文字列からは path を取り出さない", () => {
  assert.equal(extractWorktreePath("worktree:repo-1:"), null);
  assert.equal(extractWorktreePath("not-a-worktree-id"), null);
});
