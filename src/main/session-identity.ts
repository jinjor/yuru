import type { SessionProvider } from "../shared/arg-names.js";

export function toSessionKey(provider: SessionProvider, agentSessionId: string): string {
  return `${provider}:${agentSessionId}`;
}
