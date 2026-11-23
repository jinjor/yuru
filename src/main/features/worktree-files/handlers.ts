import type { CommandHandler } from "../../../shared/ipc.js";
import type { WorktreeFiles } from "./worktree-files.js";

type FilesCommand =
  | "worktreeFiles:listAll"
  | "worktreeFiles:listRecent"
  | "worktreeFiles:recordRecent"
  | "worktreeFiles:resolvePathTarget"
  | "worktreeFiles:read"
  | "worktreeFiles:write";

export function filesHandlers(worktreeFiles: WorktreeFiles): {
  [K in FilesCommand]: CommandHandler<K>;
} {
  return {
    "worktreeFiles:listAll": (worktreeId) => worktreeFiles.listAll(worktreeId),
    "worktreeFiles:listRecent": (worktreeId) => worktreeFiles.listRecent(worktreeId),
    "worktreeFiles:recordRecent": (worktreeId, filePath) =>
      worktreeFiles.recordRecent(worktreeId, filePath),
    "worktreeFiles:resolvePathTarget": (worktreeId, targetPath) =>
      worktreeFiles.resolvePathTarget(worktreeId, targetPath),
    "worktreeFiles:read": (worktreeId, filePath) => worktreeFiles.read(worktreeId, filePath),
    "worktreeFiles:write": (worktreeId, filePath, content) =>
      worktreeFiles.write(worktreeId, filePath, content),
  };
}
