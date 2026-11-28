import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { YuruUpdater } from "./yuru-updater.js";

export function yuruUpdateTopics(yuruUpdater: YuruUpdater): {
  "yuruUpdate:state": TopicSource<TopicTypes["yuruUpdate:state"]>;
} {
  return {
    "yuruUpdate:state": { load: () => yuruUpdater.getState() },
  };
}
