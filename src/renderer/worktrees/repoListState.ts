import type { RepoListItem, WorktreeListItem } from "../../shared/worktrees";

export function findWorktree(
  repos: RepoListItem[],
  worktreeId: string | null,
): WorktreeListItem | null {
  if (!worktreeId) {
    return null;
  }
  for (const repo of repos) {
    if (repo.mainWorktree.worktreeId === worktreeId) {
      return repo.mainWorktree;
    }
    const worktree = repo.taskWorktrees.find((entry) => entry.worktreeId === worktreeId);
    if (worktree) {
      return worktree;
    }
  }
  return null;
}

export function sortReposByIds(repos: RepoListItem[], repoIds: string[]): RepoListItem[] {
  const orderByRepoId = new Map(repoIds.map((repoId, index) => [repoId, index]));
  return [...repos].sort(
    (a, b) => (orderByRepoId.get(a.id) ?? repos.length) - (orderByRepoId.get(b.id) ?? repos.length),
  );
}

// 並び替え直後の一覧。repo をまたがないので、対象 repo の task worktree だけを並べ替える。
export function sortTaskWorktreesByPaths(
  repos: RepoListItem[],
  repoId: string,
  worktreePaths: string[],
): RepoListItem[] {
  const orderByPath = new Map(worktreePaths.map((worktreePath, index) => [worktreePath, index]));
  return repos.map((repo) => {
    if (repo.id !== repoId) {
      return repo;
    }
    const taskWorktrees = [...repo.taskWorktrees].sort(
      (a, b) =>
        (orderByPath.get(a.worktreePath) ?? worktreePaths.length) -
        (orderByPath.get(b.worktreePath) ?? worktreePaths.length),
    );
    return { ...repo, taskWorktrees };
  });
}
