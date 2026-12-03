import type { RepoMetadata } from "../../repos/metadata.js";
import { findRepoByWorktreeId, findRepoByWorktreePath } from "./find-repo.js";
import { findRepoByPath, loadRepos, saveRepoOrder } from "./repo-metadata.js";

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

  list(): RepoMetadata[] {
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
  async reorder(repoIds: string[]): Promise<void> {
    saveRepoOrder(repoIds);
    await this.dependencies.repoListChanged();
  }
}
