import Type, { type Static, type TSchema } from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";
import type { Result } from "./result.js";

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

export interface ChangesInvokes {
  "changes:setFileReviewed": { result: Result<void> };
}

export const changesInvokeArgs = {
  "changes:setFileReviewed": Type.Tuple([
    WorktreeId,
    FilePath,
    Type.Union([GitDiffScope, Type.Undefined()]),
    Type.Boolean() /* reviewed */,
  ]),
} satisfies { [K in keyof ChangesInvokes]: TSchema };

export interface ChangesTopics {
  // worktree の Changes とレビューの表示に要る git の状態。
  "changes:gitState": { value: WorktreeGitState };
}

export const changesTopicParams = {
  "changes:gitState": Type.Tuple([WorktreeId]),
} satisfies { [K in keyof ChangesTopics]: TSchema };
