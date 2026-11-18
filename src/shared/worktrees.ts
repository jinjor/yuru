import Type, { type Static } from "typebox";
import type { GitHubPullRequest } from "./github.js";
import type { PrimarySessionListItem } from "./sessions.js";

export interface CreatedTaskWorktree {
  worktreeId: string;
}

export interface WorktreeProcessInfo {
  pid: number;
  command: string;
}

export const WorktreeProcessRef = Type.Object({
  pid: Type.Number(),
  command: Type.String(),
});
export type WorktreeProcessRef = Static<typeof WorktreeProcessRef>;

// task worktree の branch 名に使える文字。末尾の / は不可。
export const BranchName = Type.String({ pattern: "^[a-zA-Z0-9._/-]*[a-zA-Z0-9._-]$" });

// task worktree の削除準備結果。追加確認が不要な ready になるまで renderer は
// 確認ダイアログを維持し、実際の Git 削除は別の IPC で開始する。
export type WorktreeRemovalPreparationOutcome =
  | { status: "ready" }
  // 生きたプロセスがあり削除しなかった (先に止める必要がある)
  | { status: "process_alive"; processes: WorktreeProcessInfo[] }
  // dirty の事前確認で通常削除を止めた (force 確認が必要。force=false のときだけ返る)
  | { status: "dirty" }
  // 初期化済み submodule の事前確認で通常削除を止めた
  | { status: "submodule" };

// 一覧の骨組みとしての worktree。repo と worktree の顔ぶれ・並び・Git の位置だけを表し、
// session や PR のように頻繁に変わる表示状態は持たない (それは WorktreeDetail 側)。
export interface WorktreeListItem {
  worktreeId: string;
  worktreePath: string;
  name: string;
  branch: string | null;
  headSha: string | null;
  headCommittedAt?: number;
  isMainWorktree?: boolean;
}

// 一覧の表示に必要な分だけを renderer へ渡す。worktreeOrder は taskWorktrees の並びとして
// 既に反映済みなので含めない。
export interface RepoListItem {
  id: string;
  repoPath: string;
  // origin が github.com のときの owner/repository。Terminal の Issue / PR link に使う。
  githubRepoSlug?: string;
  mainWorktree: WorktreeListItem;
  taskWorktrees: WorktreeListItem[];
}

// worktree 1 件ぶんの表示状態。カードと WorktreeView がそれぞれ worktreeId で取得・購読する。
// 一覧 (RepoListItem) と違い、session の開始・終了や最新メッセージの更新で頻繁に変わる。
export interface WorktreeDetail {
  worktreeId: string;
  primarySessions: PrimarySessionListItem[];
  // この worktree に現在結びつく全 terminal runtime。provider session は primary link、
  // ID 未確定 runtime と standalone terminal は launch target から導出する。renderer 側で
  // 「表示中の runtime がまだ生きているか」を判定するために使う。
  activeTerminalRuntimeIds: string[];
  // null は「この branch に PR が無い」ことと「まだ GitHub から取れていない」ことの両方。
  // どちらもバッジを出さないので区別しない。
  githubPullRequest: GitHubPullRequest | null;
}
