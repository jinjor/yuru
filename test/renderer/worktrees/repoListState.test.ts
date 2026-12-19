import assert from "node:assert/strict";
import { test } from "vitest";

import {
  sortReposByIds,
  sortTaskWorktreesByPaths,
} from "../../../src/renderer/worktrees/repoListState.ts";
import type { RepoListItem, WorktreeListItem } from "../../../src/shared/worktrees.ts";

function worktree(
  worktreeId: string,
  options: { isMainWorktree?: boolean } = {},
): WorktreeListItem {
  return {
    worktreeId,
    worktreePath: `/repo/${worktreeId}`,
    name: worktreeId,
    branch: worktreeId,
    headSha: "head",
    ...(options.isMainWorktree ? { isMainWorktree: true } : {}),
  };
}

function repo(id: string, taskWorktrees: WorktreeListItem[]): RepoListItem {
  return {
    id,
    repoPath: `/${id}`,
    mainWorktree: worktree(`${id}-main`, { isMainWorktree: true }),
    taskWorktrees,
  };
}

test("sortReposByIds は渡された ID の順に並べ替える", () => {
  const repos = [repo("repo-a", []), repo("repo-b", []), repo("repo-c", [])];

  const next = sortReposByIds(repos, ["repo-c", "repo-a", "repo-b"]);

  assert.deepEqual(
    next.map((entry) => entry.id),
    ["repo-c", "repo-a", "repo-b"],
  );
  assert.strictEqual(next[0], repos[2]);
});

test("sortReposByIds は ID に無い repo を末尾に残す", () => {
  const repos = [repo("repo-a", []), repo("repo-b", [])];

  const next = sortReposByIds(repos, ["repo-b"]);

  assert.deepEqual(
    next.map((entry) => entry.id),
    ["repo-b", "repo-a"],
  );
});

test("sortTaskWorktreesByPaths は対象 repo の task worktree を渡された順に並べ替える", () => {
  const repos = [
    repo("repo-a", [worktree("wt-1"), worktree("wt-2"), worktree("wt-3")]),
    repo("repo-b", [worktree("wt-4")]),
  ];

  const next = sortTaskWorktreesByPaths(repos, "repo-a", [
    "/repo/wt-3",
    "/repo/wt-1",
    "/repo/wt-2",
  ]);

  assert.deepEqual(
    next[0].taskWorktrees.map((entry) => entry.worktreeId),
    ["wt-3", "wt-1", "wt-2"],
  );
  assert.strictEqual(next[1], repos[1]);
});
