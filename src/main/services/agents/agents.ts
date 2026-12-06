import type { SessionProvider } from "../../../shared/sessions.js";
import type { Agent } from "./agent.js";
import { resolveCommandPaths, type ResolvedAgentCommand } from "./command.js";
import { agents, getAgent } from "./registry.js";

// agent CLI ごとの知識の入口。provider ごとの agent と、CLI の場所の解決。
export class Agents {
  // すべての provider の agent。
  list(): Agent[] {
    return Object.values(agents);
  }

  get(provider: SessionProvider): Agent {
    return getAgent(provider);
  }

  resolveCommandPaths(commands: readonly string[]): Promise<Map<string, ResolvedAgentCommand>> {
    return resolveCommandPaths(commands);
  }
}
