import type { AgentId } from "../../../shared/agents.js";

// 画面が agent の session を指す key (agentSessionKey)。画面から返ってきた key は、これで作り
// 直した key と照らして、どの session かを探す。
export function toSessionKey(provider: AgentId, agentSessionId: string): string {
  return `${provider}:${agentSessionId}`;
}
