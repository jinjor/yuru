import { listWorktrees } from "../../infra/git/worktree.js";
import type { RepoMetadata } from "../../metadata.js";
import { toWorktreePathKey } from "../../worktree-identity.js";
import { removeTaskWorktrees } from "./primary-session-metadata.js";

export interface CleanupStaleTaskWorktreesResult {
  removedTaskWorktreeCount: number;
  skippedRepos: CleanupSkippedRepo[];
}

interface CleanupSkippedRepo {
  repoId: string;
  repoPath: string;
  error: unknown;
}

// 実在しない worktree と、登録されていない repo の primary session の記録を消す。worktree の
// 一覧を取れなかった repo の記録は、worktree が実在するか分からないので残す。
export async function cleanupStaleTaskWorktrees(
  repos: readonly RepoMetadata[],
): Promise<CleanupStaleTaskWorktreesResult> {
  const listedPathKeysByRepoId = new Map<string, Set<string>>();
  const skippedRepos: CleanupSkippedRepo[] = [];
  for (const repo of repos) {
    try {
      const gitWorktrees = await listWorktrees(repo.repoPath);
      listedPathKeysByRepoId.set(
        repo.id,
        new Set(gitWorktrees.map((worktree) => toWorktreePathKey(worktree.path))),
      );
    } catch (error) {
      skippedRepos.push({ repoId: repo.id, repoPath: repo.repoPath, error });
    }
  }

  const skippedRepoIds = new Set(skippedRepos.map((repo) => repo.repoId));
  const removedTaskWorktreeCount = removeTaskWorktrees((entry) => {
    if (skippedRepoIds.has(entry.repoId)) {
      return false;
    }
    const listedPathKeys = listedPathKeysByRepoId.get(entry.repoId);
    return (
      listedPathKeys === undefined || !listedPathKeys.has(toWorktreePathKey(entry.worktreePath))
    );
  });
  return { removedTaskWorktreeCount, skippedRepos };
}
