import type { IpcHandler } from "../../../shared/ipc.js";
import type { YuruUpdater } from "./yuru-updater.js";

export function yuruUpdateHandlers(yuruUpdater: YuruUpdater): {
  [K in "yuruUpdate:start" | "yuruUpdate:restart"]: IpcHandler<K>;
} {
  return {
    "yuruUpdate:start": () => yuruUpdater.start(),
    "yuruUpdate:restart": () => yuruUpdater.restart(),
  };
}
