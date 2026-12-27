import Type from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";
import { GitDiffScope, type GitLineStat } from "./changes.js";

// scope ごとの、Reviewed 済みのファイル。
export type WorktreeReviewState = Record<GitDiffScope, string[]>;

// 1 ファイルの、その scope の差分とレビューの状態。Changes の 1 行に出すのと同じもの。
export interface FileReviewState {
  // diff の元の branch。Committed の差分のときだけ入る。
  baseBranch?: string;
  // scope の差分の行数。
  lineStat?: GitLineStat;
  // scope に差分があり、Reviewed のチェックを付けられるか。
  reviewable: boolean;
  // Reviewed 済みか。base branch が不明なときや読めなかったときは null。
  reviewed: boolean | null;
}

const Reviewed = Type.Boolean();

export const reviewContract = {
  invokes: {
    "review:setFileReviewed": {
      args: Type.Tuple([WorktreeId, FilePath, GitDiffScope, Reviewed]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    // worktree の各ファイルが Reviewed 済みか。base branch が不明なら null。
    "review:state": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<WorktreeReviewState | null>({}),
    },
    // 1 ファイルの、その scope の差分とレビューの状態。worktree が無くなっていれば null。
    "review:file": {
      params: Type.Tuple([WorktreeId, FilePath, GitDiffScope]),
      value: Type.Unsafe<FileReviewState | null>({}),
    },
  },
};
