import type { TopicSource } from "../../../shared/ipc.js";
import type { YuruUpdater } from "./yuru-updater.js";

export function yuruUpdateTopics(yuruUpdater: YuruUpdater): {
  "yuruUpdate:state": TopicSource<"yuruUpdate:state">;
} {
  return {
    "yuruUpdate:state": { load: () => yuruUpdater.getState() },
  };
}
