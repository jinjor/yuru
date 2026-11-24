import type { RepoMetadata } from "./metadata.js";
import { isSupportedGitRepo } from "../infra/git/repo.js";
import { listWorktrees } from "../infra/git/worktree.js";
import { loadRepos } from "./metadata.js";
import { toRepoId, toWorktreePathKey } from "../worktree-identity.js";

export async function findRepoByWorktreePath(
  worktreePath: string,
  repos: readonly RepoMetadata[] = loadRepos(),
): Promise<RepoMetadata | null> {
  const worktreePathKey = toWorktreePathKey(worktreePath);
  for (const repo of repos) {
    if (!(await isSupportedGitRepo(repo.repoPath))) {
      continue;
    }
    const worktrees = await listWorktrees(repo.repoPath);
    if (worktrees.some((worktree) => toWorktreePathKey(worktree.path) === worktreePathKey)) {
      return repo;
    }
  }
  return null;
}

// worktreeId は repoId を含むので、git を読まずに repo だけを引ける。
export function findRepoByWorktreeId(
  worktreeId: string,
  repos: readonly RepoMetadata[] = loadRepos(),
): RepoMetadata | null {
  const repoId = toRepoId(worktreeId);
  if (!repoId) {
    return null;
  }
  return repos.find((repo) => repo.id === repoId) ?? null;
}
