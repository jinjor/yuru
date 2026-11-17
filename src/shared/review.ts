import type { GitFileStatus } from "./changes.js";

export interface GitWorkingReviewCheck {
  path: string;
  unstagedReviewed: boolean;
  stagedReviewed: boolean;
}

export type GitReviewState =
  | { kind: "no-base" }
  | {
      kind: "ready";
      baseBranch: string;
      committedFiles: GitFileStatus[];
      workingChecks: GitWorkingReviewCheck[];
    };
