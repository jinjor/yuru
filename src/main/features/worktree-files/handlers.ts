import type { CommandHandler } from "../../../shared/ipc.js";
import type { WorktreeFiles } from "./worktree-files.js";

type FilesCommand =
  | "files:listAll"
  | "files:listRecent"
  | "files:recordRecent"
  | "files:resolvePathTarget"
  | "files:readWorktree"
  | "files:write";

export function filesHandlers(files: WorktreeFiles): { [K in FilesCommand]: CommandHandler<K> } {
  return {
    "files:listAll": (worktreeId) => files.listAll(worktreeId),
    "files:listRecent": (worktreeId) => files.listRecent(worktreeId),
    "files:recordRecent": (worktreeId, filePath) => files.recordRecent(worktreeId, filePath),
    "files:resolvePathTarget": (worktreeId, targetPath) =>
      files.resolvePathTarget(worktreeId, targetPath),
    "files:readWorktree": (worktreeId, filePath) => files.read(worktreeId, filePath),
    "files:write": (worktreeId, filePath, content) => files.write(worktreeId, filePath, content),
  };
}
