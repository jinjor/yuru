import type { IpcHandler } from "../../../shared/ipc.js";
import type { RateLimit } from "./rate-limit.js";

type RateLimitIpcName = "rateLimit:setContinueWhenReset";

export function rateLimitHandlers(rateLimit: RateLimit): {
  [K in RateLimitIpcName]: IpcHandler<K>;
} {
  return {
    "rateLimit:setContinueWhenReset": (terminalRuntimeId, continueWhenReset) =>
      rateLimit.setContinueWhenRateLimitResets(terminalRuntimeId, continueWhenReset),
  };
}
