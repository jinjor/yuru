import type { SessionProvider } from "../shared/sessions.js";

export function toSessionKey(provider: SessionProvider, agentSessionId: string): string {
  return `${provider}:${agentSessionId}`;
}
