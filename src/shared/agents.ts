import Type, { type Static } from "typebox";

// Yuru が扱える agent の CLI。
export const AGENT_IDS = ["claude", "codex", "devin", "antigravity"] as const;
export const AgentId = Type.Enum(AGENT_IDS);
export type AgentId = Static<typeof AgentId>;

// agent の表示名。
export const AGENT_LABELS: Record<AgentId, string> = {
  claude: "Claude",
  codex: "Codex",
  devin: "Devin",
  antigravity: "Antigravity",
};

export const agentsContract = {
  invokes: {
    // インストールされている agent。CLI を入れたり消したりしても、Yuru を起動し直すまでは
    // 変わらない。CLI を探せなかった agent は入っていないものとして扱う。
    "agents:listInstalled": {
      args: Type.Tuple([]),
      result: Type.Unsafe<AgentId[]>({}),
    },
  },
};
