import { loadMetadata, saveMetadata } from "../../repos/metadata.js";

// metadata.json のうち、repo ごとの task worktree の表示順。repo の記録の中に置いている。

// repo ID ごとの表示順。並び替えたことのない repo は入らない。
export function loadWorktreeOrders(): Map<string, string[]> {
  return new Map(
    loadMetadata().repos.flatMap((repo) =>
      repo.worktreeOrder ? [[repo.id, repo.worktreeOrder] as const] : [],
    ),
  );
}

// 送られた path の順をその repo の task worktree の表示順として書く。ここは並びだけを
// 持ち、worktree の実体は Git 側が持つ。実在しない path は読み出し時 (repo-list) に
// 捨てられるので、worktree を消した後の掃除は要らない。
export function saveWorktreeOrder(repoId: string, worktreePaths: readonly string[]): void {
  const metadata = loadMetadata();
  const repo = metadata.repos.find((entry) => entry.id === repoId);
  if (!repo) {
    throw new Error(`Yuru metadata has no repo with id "${repoId}".`);
  }
  repo.worktreeOrder = [...worktreePaths];
  saveMetadata(metadata);
}
