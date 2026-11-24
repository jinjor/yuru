import type { InvokeHandler } from "../../../shared/ipc.js";
import type { YuruUpdater } from "./yuru-updater.js";

export function yuruUpdateHandlers(yuruUpdater: YuruUpdater): {
  [K in "yuruUpdate:start" | "yuruUpdate:restart"]: InvokeHandler<K>;
} {
  return {
    "yuruUpdate:start": () => yuruUpdater.start(),
    "yuruUpdate:restart": () => yuruUpdater.restart(),
  };
}
