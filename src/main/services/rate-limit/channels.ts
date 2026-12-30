import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { RateLimit } from "./rate-limit.js";

export function createRateLimitChannels(rateLimit: RateLimit): {
  "rateLimit:stop": ChannelSource<ChannelTypes["rateLimit:stop"]>;
} {
  return {
    "rateLimit:stop": {
      load: (terminalRuntimeId) => rateLimit.getRateLimitStop(terminalRuntimeId),
    },
  };
}
