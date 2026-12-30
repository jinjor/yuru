import type { IpcHandler } from "../../../shared/ipc.js";
import type { YuruUpdate } from "./yuru-update.js";

export function createYuruUpdateHandlers(yuruUpdate: YuruUpdate): {
  [K in "yuruUpdate:start" | "yuruUpdate:restart"]: IpcHandler<K>;
} {
  return {
    "yuruUpdate:start": () => yuruUpdate.startUpdate(),
    "yuruUpdate:restart": () => yuruUpdate.restartToApplyUpdate(),
  };
}
