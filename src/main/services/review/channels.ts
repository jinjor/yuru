import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Review } from "./review.js";

export function createReviewChannels(review: Review): {
  "review:state": ChannelSource<ChannelTypes["review:state"]>;
  "review:file": ChannelSource<ChannelTypes["review:file"]>;
} {
  return {
    "review:state": {
      load: (worktreeId) => review.getReviewState(worktreeId),
    },
    "review:file": {
      load: (worktreeId, filePath, scope) => review.getFileReviewState(worktreeId, filePath, scope),
    },
  };
}
