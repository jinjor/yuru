import Type, { type Static } from "typebox";
import { WorktreeId } from "./arg-names.js";

export interface GitLineStat {
  added: number;
  deleted: number;
}

export const GitDiffScope = Type.Union([
  Type.Literal("committed"),
  Type.Literal("staged"),
  Type.Literal("unstaged"),
]);
export type GitDiffScope = Static<typeof GitDiffScope>;

export interface GitFileStatus {
  path: string;
  status: string;
  lineStat?: GitLineStat;
}

export interface GitPathState {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  // merge conflict などで unmerged な path。この場合 indexStatus / worktreeStatus は空
  // (porcelain の XY は staged/unstaged ではなく衝突の種類を表すため、そのまま入れない)
  conflicted: boolean;
  ignored: boolean;
  stagedLineStat?: GitLineStat;
  unstagedLineStat?: GitLineStat;
  // conflicted な path のみ。HEAD ↔ 作業ツリー (scope なし diff と同じ範囲) の行数
  conflictLineStat?: GitLineStat;
  // staged と unstaged の両方に変更がある場合の HEAD ↔ 作業ツリーの行数。
  combinedLineStat?: GitLineStat;
}

export type GitCommittedChanges =
  | { kind: "no-base" }
  | {
      kind: "ready";
      baseBranch: string;
      files: GitFileStatus[];
    };

// worktree の Changes の表示に要る git の状態。
export interface WorktreeGitState {
  pathStates: GitPathState[];
  // 変更のあるファイル (Conflicted・Staged・Unstaged のいずれかにあるパス)。
  changedPaths: string[];
  // Changes の Conflicted・Staged・Unstaged の段に並べるファイル。
  conflictedFiles: GitFileStatus[];
  stagedFiles: GitFileStatus[];
  unstagedFiles: GitFileStatus[];
  committedChanges: GitCommittedChanges | null;
}

export const changesContract = {
  channels: {
    // worktree の Changes の表示に要る git の状態。
    "changes:gitState": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<WorktreeGitState>({}),
    },
  },
};
