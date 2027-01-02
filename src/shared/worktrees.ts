import Type, { type Static } from "typebox";
import { WorktreeId } from "./arg-names.js";
import type { GitHubPullRequest } from "./github.js";

export type WorktreeRemovalError = { kind: "processes-started" } | { kind: "became-dirty" };

export interface WorktreeProcessInfo {
  pid: number;
  command: string;
}

export const WorktreeProcessRef = Type.Object({
  pid: Type.Number(),
  command: Type.String(),
});
export type WorktreeProcessRef = Static<typeof WorktreeProcessRef>;

export type WorktreeRemovalPreparationOutcome =
  | { status: "ready" }
  | { status: "process_alive"; processes: WorktreeProcessInfo[] }
  | { status: "dirty" }
  | { status: "submodule" };

export interface WorktreeListItem {
  worktreeId: string;
  worktreePath: string;
  name: string;
  branch: string | null;
  headSha: string | null;
  headCommittedAt?: number;
  isMainWorktree?: boolean;
}

export interface RepoListItem {
  id: string;
  repoPath: string;
  githubRepoSlug?: string;
  mainWorktree: WorktreeListItem;
  taskWorktrees: WorktreeListItem[];
}

const Force = Type.Boolean();

export const worktreesContract = {
  invokes: {
    "worktrees:prepareRemoval": {
      args: Type.Tuple([
        WorktreeId,
        Force,
        Type.Union([Type.Array(WorktreeProcessRef), Type.Null()]),
      ]),
      result: Type.Unsafe<WorktreeRemovalPreparationOutcome>({}),
    },
    "worktrees:executeRemoval": {
      args: Type.Tuple([WorktreeId, Force]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<WorktreeRemovalError>({}),
    },
  },
  channels: {
    "worktrees:repoList": {
      params: Type.Tuple([]),
      value: Type.Unsafe<RepoListItem[]>({}),
    },
    "worktrees:pullRequest": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<GitHubPullRequest | null>({}),
    },
    "worktrees:rootPath": {
      params: Type.Tuple([WorktreeId]),
      value: Type.Union([Type.String(), Type.Null()]),
    },
  },
};
