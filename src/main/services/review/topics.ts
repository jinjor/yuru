import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Review } from "./review.js";

export function reviewTopics(review: Review): {
  "review:state": TopicSource<TopicTypes["review:state"]>;
} {
  return {
    "review:state": {
      load: (worktreeId) => review.getReviewState(worktreeId),
    },
  };
}
