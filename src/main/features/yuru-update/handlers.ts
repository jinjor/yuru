import type { CommandHandler } from "../../../shared/ipc.js";
import type { YuruUpdater } from "./yuru-updater.js";

export function yuruUpdateHandlers(updater: YuruUpdater): {
  [K in "yuruUpdate:getState" | "yuruUpdate:start" | "yuruUpdate:restart"]: CommandHandler<K>;
} {
  return {
    "yuruUpdate:getState": () => updater.getState(),
    "yuruUpdate:start": () => updater.start(),
    "yuruUpdate:restart": () => updater.restart(),
  };
}
