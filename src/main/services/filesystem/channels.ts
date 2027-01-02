import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Filesystem } from "./filesystem.js";

export function createFilesystemChannels(filesystem: Filesystem): {
  "filesystem:directory": ChannelSource<ChannelTypes["filesystem:directory"]>;
} {
  return {
    "filesystem:directory": {
      load: (rootPath, relativePath) => filesystem.listDirectory(rootPath, relativePath),
      attach: ([rootPath, relativePath], invalidate) =>
        filesystem.watchDirectory(rootPath, relativePath, invalidate),
    },
  };
}
