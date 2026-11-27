import type { TopicSource } from "../../../shared/ipc.js";
import type { Errors } from "./errors.js";

export function errorsTopics(errors: Errors): { errors: TopicSource<"errors"> } {
  return {
    errors: { load: () => errors.listErrorNotices() },
  };
}
