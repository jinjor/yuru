import type { Agent } from "./agent.js";
import type { AgentId } from "../../../shared/agents.js";
import { agent as antigravityAgent } from "./antigravity/index.js";
import { agent as claudeAgent } from "./claude/index.js";
import { agent as codexAgent } from "./codex/index.js";
import { agent as devinAgent } from "./devin/index.js";

export const agents: Record<AgentId, Agent> = {
  claude: claudeAgent,
  codex: codexAgent,
  devin: devinAgent,
  antigravity: antigravityAgent,
};

export function getAgent(provider: AgentId): Agent {
  const agent = agents[provider];
  if (!agent) {
    throw new Error(`Unknown agent: ${provider}`);
  }
  return agent;
}
