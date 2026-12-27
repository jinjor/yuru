import path from "path";
import type { RepoListItem, WorktreeListItem } from "../../../shared/worktrees.js";
import type { RepoMetadata } from "../../metadata.js";
import {
  getCurrentBranch,
  getHeadCommittedAt,
  getHeadSha,
  isSupportedGitRepo,
} from "../../infra/git/repo.js";
import { listWorktrees, type WorktreeInfo } from "../../infra/git/worktree.js";
import { buildWorktreeId } from "./worktree-identity.js";

type GetGitHubRepoSlug = (repoPath: string) => Promise<string | null>;

interface WorktreeListSource {
  path: string;
  branch: string | null;
  headSha: string | null;
  headCommittedAt?: number;
}

interface RepoListSource {
  repo: RepoMetadata;
  githubRepoSlug: string | null;
  gitWorktrees: readonly WorktreeInfo[];
  mainWorktree: WorktreeListSource;
}

// 一覧は repo と worktree の顔ぶれ・Git の位置だけを組み立てる。task worktree は作成順。worktree ごとの
// それ以外の表示状態は、カードと WorktreeView が worktreeId で個別に取る。
export async function loadRepoList(
  repos: readonly RepoMetadata[],
  getGitHubRepoSlug: GetGitHubRepoSlug,
): Promise<RepoListItem[]> {
  const repoEntries = (
    await Promise.all(
      repos.map(async (repo): Promise<RepoListSource | null> => {
        if (!(await isSupportedGitRepo(repo.repoPath))) {
          return null;
        }
        const [gitWorktrees, mainWorktree, githubRepoSlug] = await Promise.all([
          listWorktrees(repo.repoPath),
          loadMainWorktree(repo.repoPath),
          getGitHubRepoSlug(repo.repoPath),
        ]);
        return { repo, githubRepoSlug, gitWorktrees, mainWorktree };
      }),
    )
  ).filter((entry): entry is RepoListSource => entry !== null);

  return repoEntries.map((entry) => {
    const { repo, githubRepoSlug, gitWorktrees, mainWorktree } = entry;
    return {
      id: repo.id,
      repoPath: repo.repoPath,
      ...(githubRepoSlug ? { githubRepoSlug } : {}),
      mainWorktree: buildWorktreeListItem(repo.id, mainWorktree, true),
      taskWorktrees: gitWorktrees.map((gitWorktree) => buildWorktreeListItem(repo.id, gitWorktree)),
    };
  });
}

async function loadMainWorktree(repoPath: string): Promise<WorktreeListSource> {
  const [branch, headSha, headCommittedAt] = await Promise.all([
    getCurrentBranch(repoPath),
    getHeadSha(repoPath),
    getHeadCommittedAt(repoPath),
  ]);
  return {
    path: repoPath,
    branch,
    headSha,
    headCommittedAt: headCommittedAt ?? undefined,
  };
}

function buildWorktreeListItem(
  repoId: string,
  gitWorktree: WorktreeListSource,
  isMainWorktree = false,
): WorktreeListItem {
  const item: WorktreeListItem = {
    worktreeId: buildWorktreeId(repoId, gitWorktree.path),
    worktreePath: gitWorktree.path,
    name: path.basename(gitWorktree.path),
    branch: gitWorktree.branch,
    headSha: gitWorktree.headSha,
    headCommittedAt: gitWorktree.headCommittedAt,
  };
  if (isMainWorktree) {
    item.isMainWorktree = true;
  }
  return item;
}
