import type { IpcHandler } from "../../../shared/ipc.js";
import type { Worktrees } from "./worktrees.js";

type WorktreesChannel =
  | "worktrees:reorder"
  | "worktrees:create"
  | "worktrees:createFromRemoteBranch"
  | "worktrees:prepareRemoval"
  | "worktrees:executeRemoval";

export function worktreesHandlers(worktrees: Worktrees): {
  [K in WorktreesChannel]: IpcHandler<K>;
} {
  return {
    "worktrees:reorder": (repoId, worktreePaths) =>
      worktrees.reorderTaskWorktrees(repoId, worktreePaths),
    "worktrees:create": (repoPath, branchName) =>
      worktrees.createTaskWorktree(repoPath, branchName),
    "worktrees:createFromRemoteBranch": (repoPath, branchName) =>
      worktrees.createFromRemoteBranch(repoPath, branchName),
    "worktrees:prepareRemoval": (worktreeId, force, processesToStop) =>
      worktrees.prepareRemoval(worktreeId, force, processesToStop),
    "worktrees:executeRemoval": (worktreeId, force) => worktrees.executeRemoval(worktreeId, force),
  };
}
