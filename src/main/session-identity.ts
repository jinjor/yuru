import type { SessionProvider } from "../shared/session.js";

export function toSessionKey(provider: SessionProvider, agentSessionId: string): string {
  return `${provider}:${agentSessionId}`;
}
