import type { GitFileStatus, GitPathState } from "./changes.js";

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

// worktree の Changes とレビューの表示に要る git の状態。
export interface WorktreeGitState {
  pathStates: GitPathState[];
  reviewState: GitReviewState | null;
  headSha: string | null;
}
