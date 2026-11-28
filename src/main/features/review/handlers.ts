import type { IpcHandler } from "../../../shared/ipc.js";
import type { Review } from "./review.js";

export function reviewHandlers(review: Review): {
  "git:setFileReviewed": IpcHandler<"git:setFileReviewed">;
} {
  return {
    "git:setFileReviewed": (worktreeId, filePath, scope, reviewed) =>
      review.setFileReviewed(worktreeId, filePath, scope, reviewed),
  };
}
