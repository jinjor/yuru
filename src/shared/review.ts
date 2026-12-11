import Type from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";
import { GitDiffScope } from "./changes.js";
import type { Result } from "./result.js";

export interface GitWorkingReviewCheck {
  path: string;
  unstagedReviewed: boolean;
  stagedReviewed: boolean;
}

export interface WorktreeReviewState {
  committedReviewedPaths: string[];
  workingChecks: GitWorkingReviewCheck[];
}

export const reviewContract = {
  invokes: {
    "review:setFileReviewed": {
      args: Type.Tuple([
        WorktreeId,
        FilePath,
        Type.Union([GitDiffScope, Type.Undefined()]),
        Type.Boolean() /* reviewed */,
      ]),
      result: Type.Unsafe<Result<void>>({}),
    },
  },
  topics: {
    // worktree の各ファイルが Reviewed 済みか。base branch が不明なら null。
    "review:state": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<WorktreeReviewState | null>({}),
    },
  },
};
