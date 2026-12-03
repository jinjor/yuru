import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { WorktreeFiles } from "./worktree-files.js";

export function filesTopics(worktreeFiles: WorktreeFiles): {
  "worktreeFiles:directory": TopicSource<TopicTypes["worktreeFiles:directory"]>;
} {
  return {
    "worktreeFiles:directory": {
      load: (rootPath, relativePath) => worktreeFiles.listDirectory(rootPath, relativePath),
      attach: ([rootPath, relativePath], invalidate) =>
        worktreeFiles.watchDirectory(rootPath, relativePath, invalidate),
    },
  };
}
