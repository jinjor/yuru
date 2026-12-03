import { loadMetadata, saveMetadata, type RepoMetadata } from "../../metadata.js";

// metadata.json のうち、Yuru に登録した repo の記録。

export function loadRepos(): RepoMetadata[] {
  return loadMetadata().repos;
}

export function findRepoByPath(repoPath: string): RepoMetadata | null {
  return loadRepos().find((repo) => repo.repoPath === repoPath) ?? null;
}

// 送られた ID の順をそのまま repo の並びとして書く。送られなかった repo (一覧を取ってから
// 並び替えるまでの間に壊れた・追加されたもの) は末尾にそのまま残す。壊れた repo の掃除は
// 起動時の Repos.cleanupBroken の仕事で、並び替えは何も消さない。
export function saveRepoOrder(repoIds: readonly string[]): void {
  const metadata = loadMetadata();
  const sentRepoIds = new Set(repoIds);

  metadata.repos = [
    ...repoIds
      .map((repoId) => metadata.repos.find((repo) => repo.id === repoId))
      .filter((repo) => repo !== undefined),
    ...metadata.repos.filter((repo) => !sentRepoIds.has(repo.id)),
  ];
  saveMetadata(metadata);
}

export function removeRepos(repoIds: ReadonlySet<string>): void {
  const metadata = loadMetadata();
  metadata.repos = metadata.repos.filter((repo) => !repoIds.has(repo.id));
  saveMetadata(metadata);
}
