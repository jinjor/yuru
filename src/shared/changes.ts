import Type, { type Static } from "typebox";

export interface GitLineStat {
  added: number;
  deleted: number;
}

export const GitDiffScope = Type.Union([
  Type.Literal("base"),
  Type.Literal("staged"),
  Type.Literal("unstaged"),
]);
export type GitDiffScope = Static<typeof GitDiffScope>;

export interface GitFileStatus {
  path: string;
  status: string;
  lineStat?: GitLineStat;
  reviewed?: boolean;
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
