import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, vi, type TestContext } from "vitest";

import {
  findRepoByWorktreeId,
  findRepoByWorktreePath,
} from "../../../../src/main/features/repos/find-repo.ts";
import { toWorktreeId } from "../../../../src/main/worktree-identity.ts";
import { isSupportedGitRepo } from "../../../../src/main/infra/git/repo.ts";
import { listWorktrees, type WorktreeInfo } from "../../../../src/main/infra/git/worktree.ts";

// repo はどれも実在しないので、git worktree list と、repo が使えるかの判定は偽物にする。
vi.mock("../../../../src/main/infra/git/worktree.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  listWorktrees: vi.fn(),
}));
vi.mock("../../../../src/main/infra/git/repo.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  isSupportedGitRepo: vi.fn(),
}));

// このテストの間、Yuru に repos が登録されている。
function registerRepos(t: TestContext, repos: { id: string; repoPath: string }[]): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-find-repo-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const metadataPath = path.join(dir, "metadata.json");
  fs.writeFileSync(metadataPath, JSON.stringify({ repos, taskWorktrees: [] }));
  vi.stubEnv("YURU_METADATA_PATH", metadataPath);
}

// git worktree list に出る 1 件。path 以外はこのテストでは見ない。
function gitWorktree(worktreePath: string): WorktreeInfo {
  return { path: worktreePath, branch: null, headSha: "sha", locked: false, createdAt: 0 };
}

test("findRepoByWorktreePath は Git worktree 一覧から所属 repo を解決する", async (t) => {
  const repos = [
    { id: "repo-a", repoPath: "/repos/a" },
    { id: "repo-b", repoPath: "/repos/b" },
  ];
  registerRepos(t, repos);
  const listedRepoPaths: string[] = [];

  vi.mocked(listWorktrees).mockImplementation(async (repoPath) => {
    listedRepoPaths.push(repoPath);
    return repoPath === "/repos/a"
      ? [gitWorktree("/repos/a/.yuru/worktrees/task-a")]
      : [gitWorktree("/repos/b/.yuru/worktrees/task-b")];
  });
  vi.mocked(isSupportedGitRepo).mockResolvedValue(true);

  const repo = await findRepoByWorktreePath("/repos/b/.yuru/worktrees/task-b/../task-b");

  assert.deepEqual(repo, repos[1]);
  assert.deepEqual(listedRepoPaths, ["/repos/a", "/repos/b"]);
});

test("findRepoByWorktreePath は一致する Git worktree がなければ null を返す", async (t) => {
  registerRepos(t, [{ id: "repo-a", repoPath: "/repos/a" }]);
  vi.mocked(listWorktrees).mockResolvedValue([gitWorktree("/repos/a/.yuru/worktrees/task-a")]);
  vi.mocked(isSupportedGitRepo).mockResolvedValue(true);

  const repo = await findRepoByWorktreePath("/repos/a/.yuru/worktrees/missing");

  assert.equal(repo, null);
});

test("findRepoByWorktreePath は利用できない登録 repo を読み飛ばす", async (t) => {
  const repos = [
    { id: "missing", repoPath: "/repos/missing" },
    { id: "repo-a", repoPath: "/repos/a" },
  ];
  registerRepos(t, repos);
  const listedRepoPaths: string[] = [];

  vi.mocked(listWorktrees).mockImplementation(async (repoPath) => {
    listedRepoPaths.push(repoPath);
    return [gitWorktree("/repos/a/.yuru/worktrees/task-a")];
  });
  vi.mocked(isSupportedGitRepo).mockImplementation(
    async (repoPath) => repoPath !== "/repos/missing",
  );

  const repo = await findRepoByWorktreePath("/repos/a/.yuru/worktrees/task-a");

  assert.deepEqual(repo, repos[1]);
  assert.deepEqual(listedRepoPaths, ["/repos/a"]);
});

test("findRepoByWorktreeId は worktreeId が持つ repoId から repo を解決する", (t) => {
  const repos = [
    { id: "repo-a", repoPath: "/repos/a" },
    { id: "repo-b", repoPath: "/repos/b" },
  ];
  registerRepos(t, repos);

  // worktree path にコロンが含まれても repoId だけを取り出す。
  const worktreeId = toWorktreeId("repo-b", "/repos/b/.yuru/worktrees/task:1");

  assert.deepEqual(findRepoByWorktreeId(worktreeId), repos[1]);
});

test("findRepoByWorktreeId は未登録の repo と worktreeId でない文字列に null を返す", (t) => {
  registerRepos(t, [{ id: "repo-a", repoPath: "/repos/a" }]);

  assert.equal(findRepoByWorktreeId(toWorktreeId("repo-b", "/repos/b")), null);
  assert.equal(findRepoByWorktreeId("/repos/a"), null);
});
