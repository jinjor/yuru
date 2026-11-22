import type { CommandHandler } from "../../../shared/ipc.js";
import type { WorktreeFiles } from "./worktree-files.js";

type FilesCommand =
  | "files:listAll"
  | "files:listRecent"
  | "files:recordRecent"
  | "files:resolvePathTarget"
  | "files:readWorktree"
  | "files:write";

export function filesHandlers(worktreeFiles: WorktreeFiles): {
  [K in FilesCommand]: CommandHandler<K>;
} {
  return {
    "files:listAll": (worktreeId) => worktreeFiles.listAll(worktreeId),
    "files:listRecent": (worktreeId) => worktreeFiles.listRecent(worktreeId),
    "files:recordRecent": (worktreeId, filePath) =>
      worktreeFiles.recordRecent(worktreeId, filePath),
    "files:resolvePathTarget": (worktreeId, targetPath) =>
      worktreeFiles.resolvePathTarget(worktreeId, targetPath),
    "files:readWorktree": (worktreeId, filePath) => worktreeFiles.read(worktreeId, filePath),
    "files:write": (worktreeId, filePath, content) =>
      worktreeFiles.write(worktreeId, filePath, content),
  };
}
