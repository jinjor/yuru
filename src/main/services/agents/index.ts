// agents の外から使えるのは、このモジュールが export するものだけ。
// agent CLI ごとの知識は main/agents の中に閉じ込める。
export type {
  Agent,
  AgentTerminal,
  Launch,
  StartedAgent,
  WorktreeLaunch,
  WorktreeContext,
} from "./agent.js";
export { Agents } from "./agents.js";
export type { ResolvedAgentCommand } from "./command.js";
export type { WorktreeSessionHint } from "./session-detection.js";
