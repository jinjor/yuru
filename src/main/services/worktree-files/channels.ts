import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { WorktreeFiles } from "./worktree-files.js";

export function createFilesChannels(worktreeFiles: WorktreeFiles): {
  "worktreeFiles:directory": ChannelSource<ChannelTypes["worktreeFiles:directory"]>;
} {
  return {
    "worktreeFiles:directory": {
      load: (rootPath, relativePath) => worktreeFiles.listDirectory(rootPath, relativePath),
      attach: ([rootPath, relativePath], invalidate) =>
        worktreeFiles.watchDirectory(rootPath, relativePath, invalidate),
    },
  };
}
