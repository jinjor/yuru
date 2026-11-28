import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Errors } from "../errors/index.js";
import { loadGitState } from "./review.js";

export function reviewTopics(
  options: { saveEnergy: boolean },
  features: { errors: Errors },
): { "review:gitState": TopicSource<TopicTypes["review:gitState"]> } {
  return {
    // リポジトリの大きさに比例して重くなるので、省エネのときはフォーカス中だけ読み直す。
    "review:gitState": {
      load: (worktreeId) => loadGitState(worktreeId, features.errors),
      poll: { intervalMs: 3000, whileFocused: options.saveEnergy },
    },
  };
}
