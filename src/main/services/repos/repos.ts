import { isSupportedGitRepo } from "../../infra/git/repo.js";
import type { RepoMetadata } from "../../metadata.js";
import { findRepoByWorktreeId, findRepoByWorktreePath } from "./find-repo.js";
import { findRepoByPath, loadRepos, removeRepos, saveRepoOrder } from "./repo-metadata.js";

interface ReposDependencies {
  // repo の並びが変わったことを、repo の一覧を表示している側に知らせる。
  repoListChanged(): Promise<void>;
}

// Yuru に登録した repo の記録。登録は yuru コマンドが metadata.json に直接書く。
export class Repos {
  private readonly dependencies: ReposDependencies;

  constructor(dependencies: ReposDependencies) {
    this.dependencies = dependencies;
  }

  listRepos(): RepoMetadata[] {
    return loadRepos();
  }

  findById(repoId: string): RepoMetadata | null {
    return loadRepos().find((repo) => repo.id === repoId) ?? null;
  }

  findByPath(repoPath: string): RepoMetadata | null {
    return findRepoByPath(repoPath);
  }

  // worktreeId は repoId を含むので、git を読まずに repo だけを引ける。
  findByWorktreeId(worktreeId: string): RepoMetadata | null {
    return findRepoByWorktreeId(worktreeId);
  }

  // worktree の path から、その worktree を持つ repo を git に聞いて引く。
  findByWorktreePath(worktreePath: string): Promise<RepoMetadata | null> {
    return findRepoByWorktreePath(worktreePath);
  }

  // 並び替えは renderer が持っている一覧の全 repo を順に送る。metadata 側の検証はせず、
  // 送られた順をそのまま書く。
  async reorderRepos(repoIds: string[]): Promise<void> {
    saveRepoOrder(repoIds);
    await this.dependencies.repoListChanged();
  }

  // repoPath が Git repository でなくなった repo を消し、消した repo を返す。
  async cleanupBroken(): Promise<RepoMetadata[]> {
    const brokenRepos: RepoMetadata[] = [];
    for (const repo of loadRepos()) {
      if (!(await isSupportedGitRepo(repo.repoPath))) {
        brokenRepos.push(repo);
      }
    }
    if (brokenRepos.length > 0) {
      removeRepos(new Set(brokenRepos.map((repo) => repo.id)));
    }
    return brokenRepos;
  }
}
