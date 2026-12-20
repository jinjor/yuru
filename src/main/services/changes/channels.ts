import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Changes } from "./changes.js";

export function changesChannels(
  changes: Changes,
  options: { saveEnergy: boolean },
): { "changes:gitState": ChannelSource<ChannelTypes["changes:gitState"]> } {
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
