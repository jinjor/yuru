import type { CommandHandler } from "../../../shared/ipc.js";
import type { YuruUpdater } from "./yuru-updater.js";

export function yuruUpdateHandlers(yuruUpdater: YuruUpdater): {
  [K in "yuruUpdate:start" | "yuruUpdate:restart"]: CommandHandler<K>;
} {
  return {
    "yuruUpdate:start": () => yuruUpdater.start(),
    "yuruUpdate:restart": () => yuruUpdater.restart(),
  };
}
