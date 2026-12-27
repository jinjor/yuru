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

export const GitChangeScope = Type.Union([GitDiffScope, Type.Literal("conflicted")]);
export type GitChangeScope = Static<typeof GitChangeScope>;

export interface GitFileStatus {
  path: string;
  status: string;
  lineStat?: GitLineStat;
}

export interface GitPathState {
  path: string;
  indexStatus: string;
  worktreeStatus: string;
  conflicted: boolean;
  ignored: boolean;
  stagedLineStat?: GitLineStat;
  unstagedLineStat?: GitLineStat;
  conflictLineStat?: GitLineStat;
}

export type GitCommittedChanges =
  | { kind: "no-base" }
  | {
      kind: "ready";
      baseBranch: string;
      files: GitFileStatus[];
    };

export interface WorktreeGitState {
  pathStates: GitPathState[];
  changedPaths: string[];
  conflictedFiles: GitFileStatus[];
  stagedFiles: GitFileStatus[];
  unstagedFiles: GitFileStatus[];
  committedChanges: GitCommittedChanges | null;
}

export const changesContract = {
  channels: {
    "changes:gitState": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<WorktreeGitState>({}),
    },
  },
};
