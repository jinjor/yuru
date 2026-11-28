import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Errors } from "./errors.js";

export function errorsTopics(errors: Errors): { errors: TopicSource<TopicTypes["errors"]> } {
  return {
    errors: { load: () => errors.listErrorNotices() },
  };
}
