import type { IpcHandler } from "../../../shared/ipc.js";
import type { Review } from "./review.js";

export function reviewHandlers(review: Review): {
  "review:setFileReviewed": IpcHandler<"review:setFileReviewed">;
} {
  return {
    "review:setFileReviewed": (worktreeId, filePath, scope, reviewed) =>
      review.setFileReviewed(worktreeId, filePath, scope, reviewed),
  };
}
