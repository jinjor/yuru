import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Changes } from "./changes.js";

export function changesTopics(
  changes: Changes,
  options: { saveEnergy: boolean },
): { "changes:gitState": TopicSource<TopicTypes["changes:gitState"]> } {
  return {
    // リポジトリの大きさに比例して重くなるので、省エネのときはフォーカス中だけ読み直す。
    "changes:gitState": {
      load: (worktreeId) => changes.loadGitState(worktreeId),
      poll: { intervalMs: 3000, whileFocused: options.saveEnergy },
      attach:
        ([worktreeId]) =>
        () => {
          changes.forgetSnapshot(worktreeId);
        },
    },
  };
}
