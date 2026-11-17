import type { CommandHandler } from "../../../shared/ipc.js";
import { getReviewState, setFileReviewed } from "./review.js";

export const reviewHandlers: {
  [K in "git:reviewState" | "git:setFileReviewed"]: CommandHandler<K>;
} = {
  "git:reviewState": getReviewState,
  "git:setFileReviewed": setFileReviewed,
};
