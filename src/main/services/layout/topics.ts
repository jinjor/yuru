import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Layout } from "./layout.js";

export function layoutTopics(layout: Layout): {
  "layout:state": TopicSource<TopicTypes["layout:state"]>;
} {
  return {
    "layout:state": { load: () => layout.loadLayoutState() },
  };
}
