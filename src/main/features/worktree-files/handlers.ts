import type { InvokeHandler } from "../../../shared/ipc.js";
import type { WorktreeFiles } from "./worktree-files.js";

type FilesChannel =
  | "worktreeFiles:listAll"
  | "worktreeFiles:listRecent"
  | "worktreeFiles:recordRecent"
  | "worktreeFiles:resolvePathTarget"
  | "worktreeFiles:read"
  | "worktreeFiles:listDirectory"
  | "worktreeFiles:showPathMenu"
  | "worktreeFiles:write";

export function filesHandlers(worktreeFiles: WorktreeFiles): {
  [K in FilesChannel]: InvokeHandler<K>;
} {
  return {
    "worktreeFiles:listAll": (worktreeId) => worktreeFiles.listAll(worktreeId),
    "worktreeFiles:listRecent": (worktreeId) => worktreeFiles.listRecent(worktreeId),
    "worktreeFiles:recordRecent": (worktreeId, filePath) =>
      worktreeFiles.recordRecent(worktreeId, filePath),
    "worktreeFiles:resolvePathTarget": (worktreeId, targetPath) =>
      worktreeFiles.resolvePathTarget(worktreeId, targetPath),
    "worktreeFiles:read": (worktreeId, filePath) => worktreeFiles.read(worktreeId, filePath),
    "worktreeFiles:listDirectory": (rootPath, relativePath) =>
      worktreeFiles.listDirectory(rootPath, relativePath),
    "worktreeFiles:showPathMenu": (worktreeId, filePath) =>
      worktreeFiles.showPathMenu(worktreeId, filePath),
    "worktreeFiles:write": (worktreeId, filePath, content) =>
      worktreeFiles.write(worktreeId, filePath, content),
  };
}
