import type { CommandHandler } from "../../../shared/ipc.js";
import { setFileReviewed } from "./review.js";

export interface ReviewHandlersDependencies {
  // Reviewed の記録が変わったことを、表示している側に知らせる。
  reviewChanged(): void;
}

export function reviewHandlers(dependencies: ReviewHandlersDependencies): {
  "git:setFileReviewed": CommandHandler<"git:setFileReviewed">;
} {
  return {
    "git:setFileReviewed": async (worktreeId, filePath, scope, reviewed) => {
      const result = await setFileReviewed(worktreeId, filePath, scope, reviewed);
      dependencies.reviewChanged();
      return result;
    },
  };
}
