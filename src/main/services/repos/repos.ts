import { isSupportedGitRepo } from "../../infra/git/repo.js";
import type { RepoMetadata } from "../../metadata.js";
import { loadRepos, removeRepos, saveRepoOrder } from "./repo-metadata.js";

interface ReposDependencies {
  onRepoListChanged(): Promise<void>;
}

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

  async reorderRepos(repoIds: string[]): Promise<void> {
    saveRepoOrder(repoIds);
    await this.dependencies.onRepoListChanged();
  }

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
