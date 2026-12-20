import { loadRepoMetadata, saveRepoMetadata, type RepoMetadata } from "../../metadata.js";

// metadata.json のうち、Yuru に登録した repo の記録。

export function loadRepos(): RepoMetadata[] {
  return loadRepoMetadata();
}

export function findRepoByPath(repoPath: string): RepoMetadata | null {
  return loadRepos().find((repo) => repo.repoPath === repoPath) ?? null;
}

// 送られた ID の順をそのまま repo の並びとして書く。送られなかった repo (一覧を取ってから
// 並び替えるまでの間に壊れた・追加されたもの) は末尾にそのまま残す。壊れた repo の掃除は
// 起動時の Repos.cleanupBroken の仕事で、並び替えは何も消さない。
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
