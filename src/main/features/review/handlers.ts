import type { CommandHandler } from "../../../shared/ipc.js";
import type { Errors } from "../errors/index.js";
import { setFileReviewed } from "./review.js";

interface ReviewHandlersDependencies {
  // Reviewed の記録が変わったことを、表示している側に知らせる。
  reviewChanged(): void;
}

export function reviewHandlers(
  dependencies: ReviewHandlersDependencies,
  features: { errors: Errors },
): {
  "git:setFileReviewed": CommandHandler<"git:setFileReviewed">;
} {
  return {
    "git:setFileReviewed": async (worktreeId, filePath, scope, reviewed) => {
      const result = await setFileReviewed(worktreeId, filePath, scope, reviewed, features.errors);
      dependencies.reviewChanged();
      return result;
    },
  };
}
