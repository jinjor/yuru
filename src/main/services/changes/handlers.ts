import type { IpcHandler } from "../../../shared/ipc.js";
import type { Changes } from "./changes.js";

export function changesHandlers(changes: Changes): {
  "git:setFileReviewed": IpcHandler<"git:setFileReviewed">;
} {
  return {
    "git:setFileReviewed": (worktreeId, filePath, scope, reviewed) =>
      changes.setFileReviewed(worktreeId, filePath, scope, reviewed),
  };
}
