import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Changes } from "./changes.js";

export function createChangesChannels(
  changes: Changes,
  options: { saveEnergy: boolean },
): { "changes:gitState": ChannelSource<ChannelTypes["changes:gitState"]> } {
  return {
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
