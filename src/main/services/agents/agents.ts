import type { Agent, AgentId } from "./agent.js";
import { resolveCommandPaths, type ResolvedCommands } from "../../infra/command-paths.js";
import { agents, getAgent } from "./registry.js";

// agent CLI ごとの知識の入口。provider ごとの agent と、CLI の場所の解決。
export class Agents {
  // すべての provider の agent。
  list(): Agent[] {
    return Object.values(agents);
  }

  get(provider: AgentId): Agent {
    return getAgent(provider);
  }

  resolveCommandPaths(commands: readonly string[]): Promise<ResolvedCommands> {
    return resolveCommandPaths(commands);
  }
}
