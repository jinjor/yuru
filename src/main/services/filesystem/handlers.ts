import type { IpcHandler } from "../../../shared/ipc.js";
import type { Filesystem } from "./filesystem.js";

type FilesystemIpcName = "filesystem:showPathMenu";

export function createFilesystemHandlers(filesystem: Filesystem): {
  [K in FilesystemIpcName]: IpcHandler<K>;
} {
  return {
    "filesystem:showPathMenu": (absolutePath, relativePath) =>
      filesystem.showPathMenu(absolutePath, relativePath),
  };
}
