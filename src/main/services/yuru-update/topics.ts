import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { YuruUpdate } from "./yuru-update.js";

export function yuruUpdateTopics(yuruUpdate: YuruUpdate): {
  "yuruUpdate:state": TopicSource<TopicTypes["yuruUpdate:state"]>;
} {
  return {
    "yuruUpdate:state": { load: () => yuruUpdate.getState() },
  };
}
