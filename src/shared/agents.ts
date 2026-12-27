import Type, { type Static } from "typebox";

const AGENT_IDS = ["claude", "codex", "devin", "antigravity"] as const;
export const AgentId = Type.Enum(AGENT_IDS);
export type AgentId = Static<typeof AgentId>;

export const AGENT_LABELS: Record<AgentId, string> = {
  claude: "Claude",
  codex: "Codex",
  devin: "Devin",
  antigravity: "Antigravity",
};

export const agentsContract = {
  invokes: {
    "agents:listInstalled": {
      args: Type.Tuple([]),
      result: Type.Unsafe<AgentId[]>({}),
    },
  },
};
