import type { IpcHandler } from "../../../shared/ipc.js";
import type { WorktreeFiles } from "./worktree-files.js";

type FilesIpcName =
  | "worktreeFiles:listAll"
  | "worktreeFiles:listRecent"
  | "worktreeFiles:recordRecent"
  | "worktreeFiles:resolvePathLink"
  | "worktreeFiles:showPathMenu"
  | "worktreeFiles:write";

export function createWorktreeFilesHandlers(worktreeFiles: WorktreeFiles): {
  [K in FilesIpcName]: IpcHandler<K>;
} {
  return {
    "worktreeFiles:listAll": (worktreeId) => worktreeFiles.listAll(worktreeId),
    "worktreeFiles:listRecent": (worktreeId) => worktreeFiles.listRecent(worktreeId),
    "worktreeFiles:recordRecent": (worktreeId, filePath) =>
      worktreeFiles.recordRecent(worktreeId, filePath),
    "worktreeFiles:resolvePathLink": (worktreeId, rawPath) =>
      worktreeFiles.resolvePathLink(worktreeId, rawPath),
    "worktreeFiles:showPathMenu": (worktreeId, filePath) =>
      worktreeFiles.showPathMenu(worktreeId, filePath),
    "worktreeFiles:write": (worktreeId, filePath, content) =>
      worktreeFiles.writeFile(worktreeId, filePath, content),
  };
}
