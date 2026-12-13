import Type, { type Static } from "typebox";
import { RepoId, WorktreeId } from "./arg-names.js";
import type { GitHubPullRequest } from "./github.js";

export type CreateWorktreeError =
  | { kind: "repo-not-registered"; repoPath: string }
  | { kind: "worktree-exists"; worktreeName: string }
  | { kind: "branch-exists"; branchName: string }
  | { kind: "git-failed"; message: string; detail?: string };

// 削除確認後に状態が変わって削除を中断した理由 (Error ログにも warning として残る)。
export type WorktreeRemovalError = { kind: "processes-started" } | { kind: "became-dirty" };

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
// session や PR のように頻繁に変わる表示状態は持たない (それぞれ別に購読する)。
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

const RepoPath = Type.String();
const WorktreePath = Type.String();

export const worktreesContract = {
  invokes: {
    // 並び替え後の、その repo の全 task worktree path。今ある worktree と食い違えば保存しない。
    "worktrees:reorder": {
      args: Type.Tuple([RepoId, Type.Array(WorktreePath)]),
      result: Type.Unsafe<void>({}),
    },
    "worktrees:create": {
      args: Type.Tuple([RepoPath, BranchName]),
      result: Type.Unsafe<CreatedTaskWorktree>({}),
      error: Type.Unsafe<CreateWorktreeError>({}),
    },
    "worktrees:createFromRemoteBranch": {
      args: Type.Tuple([RepoPath, BranchName]),
      result: Type.Unsafe<CreatedTaskWorktree>({}),
      error: Type.Unsafe<CreateWorktreeError>({}),
    },
    "worktrees:prepareRemoval": {
      args: Type.Tuple(
        [
          WorktreeId,
          Type.Boolean() /* force */,
          Type.Optional(Type.Union([Type.Array(WorktreeProcessRef), Type.Undefined()])),
        ],
        { minItems: 2 },
      ),
      result: Type.Unsafe<WorktreeRemovalPreparationOutcome>({}),
    },
    "worktrees:executeRemoval": {
      args: Type.Tuple([WorktreeId, Type.Boolean() /* force */]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<WorktreeRemovalError>({}),
    },
  },
  topics: {
    // repo と worktree の顔ぶれ・並び・Git の位置だけ。session や PR は含まない。
    "worktrees:repoList": {
      params: Type.Tuple([]),
      value: Type.Unsafe<RepoListItem[]>({}),
    },
    // worktree の branch の PR。null は「この branch に PR が無い」ことと「まだ GitHub から
    // 取れていない」ことの両方。どちらもバッジを出さないので区別しない。
    "worktrees:pullRequest": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<GitHubPullRequest | null>({}),
    },
  },
};
