import type { RepoTaskWorktreePaths } from "../worktrees/index.js";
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
// WONTFIX: 起動時の worktree 一覧取得中に別インスタンスの Yuru が新規作成した worktree の
// primary 記録も消えうるが、起動中のごく短い競合のため複雑さを増やさず割り切る。
export function cleanupStaleTaskWorktrees(
  repos: readonly RepoTaskWorktreePaths[],
): CleanupStaleTaskWorktreesResult {
  const listedPathsByRepoId = new Map<string, Set<string>>();
  const skippedRepos: CleanupSkippedRepo[] = [];
  for (const { repoId, repoPath, worktreePaths } of repos) {
    if (worktreePaths.ok) {
      listedPathsByRepoId.set(repoId, new Set(worktreePaths.data));
    } else {
      skippedRepos.push({ repoId, repoPath, error: worktreePaths.error });
    }
  }

  const skippedRepoIds = new Set(skippedRepos.map((repo) => repo.repoId));
  const removedTaskWorktreeCount = removeTaskWorktrees((entry) => {
    if (skippedRepoIds.has(entry.repoId)) {
      return false;
    }
    const listedPaths = listedPathsByRepoId.get(entry.repoId);
    return listedPaths === undefined || !listedPaths.has(entry.worktreePath);
  });
  return { removedTaskWorktreeCount, skippedRepos };
}
