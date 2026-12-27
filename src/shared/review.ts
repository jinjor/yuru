import Type from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";
import { GitDiffScope, type GitLineStat } from "./changes.js";

export type WorktreeReviewState = Record<GitDiffScope, string[]>;

export interface FileReviewState {
  baseBranch?: string;
  lineStat?: GitLineStat;
  reviewable: boolean;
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
    "review:state": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<WorktreeReviewState | null>({}),
    },
    "review:file": {
      params: Type.Tuple([WorktreeId, FilePath, GitDiffScope]),
      value: Type.Unsafe<FileReviewState | null>({}),
    },
  },
};
