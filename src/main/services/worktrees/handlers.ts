import type { IpcHandler } from "../../../shared/ipc.js";
import type { Worktrees } from "./worktrees.js";

type WorktreesIpcName = "worktrees:prepareRemoval" | "worktrees:executeRemoval";

export function createWorktreesHandlers(worktrees: Worktrees): {
  [K in WorktreesIpcName]: IpcHandler<K>;
} {
  return {
    "worktrees:prepareRemoval": (worktreeId, force, processesToStop) =>
      worktrees.prepareRemoval(worktreeId, force, processesToStop),
    "worktrees:executeRemoval": (worktreeId, force) => worktrees.executeRemoval(worktreeId, force),
  };
}
