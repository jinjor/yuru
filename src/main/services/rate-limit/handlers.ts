import type { IpcHandler } from "../../../shared/ipc.js";
import type { RateLimit } from "./rate-limit.js";

type RateLimitChannel = "rateLimit:setContinueWhenReset";

export function rateLimitHandlers(rateLimit: RateLimit): {
  [K in RateLimitChannel]: IpcHandler<K>;
} {
  return {
    "rateLimit:setContinueWhenReset": (terminalRuntimeId, continueWhenReset) =>
      rateLimit.setContinueWhenRateLimitResets(terminalRuntimeId, continueWhenReset),
  };
}
