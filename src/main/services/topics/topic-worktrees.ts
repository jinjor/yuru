import path from "path";
import type { TopicWorktree } from "../../../shared/topics.js";
import type { RepoListItem, WorktreeListItem } from "../../../shared/worktrees.js";
import type { StoredTopic } from "./store.js";

interface IndexedWorktree {
  repo: RepoListItem;
  worktree: WorktreeListItem;
}

function indexWorktreesByPath(repoList: readonly RepoListItem[]): Map<string, IndexedWorktree> {
  const index = new Map<string, IndexedWorktree>();
  for (const repo of repoList) {
    for (const worktree of [repo.mainWorktree, ...repo.taskWorktrees]) {
      index.set(path.resolve(worktree.worktreePath), { repo, worktree });
    }
  }
  return index;
}

function buildTopicWorktree(
  topicRepoId: string,
  indexed: IndexedWorktree,
  createdByTopic: boolean,
): TopicWorktree {
  const name = indexed.worktree.isMainWorktree ? "main" : indexed.worktree.name;
  const otherRepoName =
    indexed.repo.id === topicRepoId ? null : path.basename(indexed.repo.repoPath);
  return {
    worktreeId: indexed.worktree.worktreeId,
    worktreePath: indexed.worktree.worktreePath,
    repoId: indexed.repo.id,
    name,
    otherRepoName,
    label: otherRepoName === null ? name : `${otherRepoName}/${name}`,
    branch: indexed.worktree.branch,
    headSha: indexed.worktree.headSha,
    isMain: indexed.repo.id === topicRepoId && indexed.worktree.isMainWorktree === true,
    createdByTopic,
  };
}

export function buildTopicWorktrees(
  topic: StoredTopic,
  repoList: readonly RepoListItem[],
): TopicWorktree[] {
  const index = indexWorktreesByPath(repoList);
  const repo = repoList.find((entry) => entry.id === topic.repoId);
  if (!repo) {
    return [];
  }
  const main = buildTopicWorktree(topic.repoId, { repo, worktree: repo.mainWorktree }, false);
  const linked = topic.worktrees.flatMap((stored) => {
    const indexed = index.get(stored.worktreePath);
    return indexed && indexed.worktree.worktreeId !== main.worktreeId
      ? [buildTopicWorktree(topic.repoId, indexed, stored.createdByTopic)]
      : [];
  });
  return [main, ...linked];
}

export function listUnlinkedWorktrees(
  topics: readonly StoredTopic[],
  repoList: readonly RepoListItem[],
): WorktreeListItem[] {
  const linkedPaths = new Set(
    topics.flatMap((topic) => topic.worktrees.map((worktree) => worktree.worktreePath)),
  );
  return repoList
    .flatMap((repo) => repo.taskWorktrees)
    .filter((worktree) => !linkedPaths.has(path.resolve(worktree.worktreePath)));
}
