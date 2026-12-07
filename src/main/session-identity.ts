import type { AgentId } from "../shared/agents.js";

export function toSessionKey(provider: AgentId, agentSessionId: string): string {
  return `${provider}:${agentSessionId}`;
}
