import { loadRepoMetadata, saveRepoMetadata, type RepoMetadata } from "../../metadata.js";

export function loadRepos(): RepoMetadata[] {
  return loadRepoMetadata();
}

export function saveRepoOrder(repoIds: readonly string[]): void {
  saveRepoMetadata((repos) => {
    const known = new Set(repos.map((repo) => repo.id));
    const sent = repoIds.filter((repoId) => known.has(repoId));
    const sentSet = new Set(sent);
    return [...sent, ...repos.filter((repo) => !sentSet.has(repo.id)).map((repo) => repo.id)];
  });
}

export function removeRepos(repoIds: ReadonlySet<string>): void {
  saveRepoMetadata((repos) => repos.filter((repo) => !repoIds.has(repo.id)).map((repo) => repo.id));
}
