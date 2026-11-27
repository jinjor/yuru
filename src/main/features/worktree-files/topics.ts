import type { TopicSource } from "../../../shared/ipc.js";
import type { WorktreeFiles } from "./worktree-files.js";

export function filesTopics(worktreeFiles: WorktreeFiles): {
  "worktreeFiles:directory": TopicSource<"worktreeFiles:directory">;
} {
  return {
    "worktreeFiles:directory": {
      load: (rootPath, relativePath) => worktreeFiles.listDirectory(rootPath, relativePath),
      attach: ([rootPath, relativePath], invalidate) =>
        worktreeFiles.watchDirectory(rootPath, relativePath, invalidate),
    },
  };
}
