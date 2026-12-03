import type { IpcHandler } from "../../../shared/ipc.js";
import type { Worktrees } from "./worktrees.js";

type WorktreesChannel =
  | "worktrees:reorder"
  | "worktree:create"
  | "worktree:createFromRemoteBranch"
  | "worktree:prepareRemoval"
  | "worktree:executeRemoval";

export function worktreesHandlers(worktrees: Worktrees): {
  [K in WorktreesChannel]: IpcHandler<K>;
} {
  return {
    "worktrees:reorder": (repoId, worktreePaths) =>
      worktrees.reorderTaskWorktrees(repoId, worktreePaths),
    "worktree:create": (repoPath, branchName) => worktrees.create(repoPath, branchName),
    "worktree:createFromRemoteBranch": (repoPath, branchName) =>
      worktrees.createFromRemoteBranch(repoPath, branchName),
    "worktree:prepareRemoval": (worktreeId, force, processesToStop) =>
      worktrees.prepareRemoval(worktreeId, force, processesToStop),
    "worktree:executeRemoval": (worktreeId, force) => worktrees.executeRemoval(worktreeId, force),
  };
}
