import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Review } from "./review.js";

export function reviewTopics(
  review: Review,
  options: { saveEnergy: boolean },
): { "review:gitState": TopicSource<TopicTypes["review:gitState"]> } {
  return {
    // リポジトリの大きさに比例して重くなるので、省エネのときはフォーカス中だけ読み直す。
    "review:gitState": {
      load: (worktreeId) => review.loadGitState(worktreeId),
      poll: { intervalMs: 3000, whileFocused: options.saveEnergy },
    },
  };
}
