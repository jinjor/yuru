import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { RateLimit } from "./rate-limit.js";

export function rateLimitTopics(rateLimit: RateLimit): {
  "rateLimit:stop": TopicSource<TopicTypes["rateLimit:stop"]>;
} {
  return {
    "rateLimit:stop": {
      load: (terminalRuntimeId) => rateLimit.getRateLimitStop(terminalRuntimeId),
    },
  };
}
