import type { IpcHandler } from "../../../shared/ipc.js";
import type { Worktrees } from "./worktrees.js";

type WorktreesChannel = "worktrees:prepareRemoval" | "worktrees:executeRemoval";

export function worktreesHandlers(worktrees: Worktrees): {
  [K in WorktreesChannel]: IpcHandler<K>;
} {
  return {
    "worktrees:prepareRemoval": (worktreeId, force, processesToStop) =>
      worktrees.prepareRemoval(worktreeId, force, processesToStop),
    "worktrees:executeRemoval": (worktreeId, force) => worktrees.executeRemoval(worktreeId, force),
  };
}
