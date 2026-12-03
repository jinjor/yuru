import type { IpcHandler } from "../../../shared/ipc.js";
import type { Changes } from "./changes.js";

export function changesHandlers(changes: Changes): {
  "changes:setFileReviewed": IpcHandler<"changes:setFileReviewed">;
} {
  return {
    "changes:setFileReviewed": (worktreeId, filePath, scope, reviewed) =>
      changes.setFileReviewed(worktreeId, filePath, scope, reviewed),
  };
}
