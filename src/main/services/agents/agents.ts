import type { Agent } from "./agent.js";
import type { AgentId } from "../../../shared/agents.js";
import { resolveCommandPaths, type ResolvedCommand } from "../../infra/command-paths.js";
import type { Errors } from "../errors/index.js";
import { agents, getAgent } from "./registry.js";

// インストールされている agent と、その CLI の場所。
export interface InstalledAgent {
  agent: Agent;
  command: ResolvedCommand;
}

// agent CLI ごとの知識の入口。provider ごとの agent と、どの agent がインストールされているか。
export class Agents {
  private readonly errors: Errors;
  // ログインシェルが最後まで答えたときに見つかった agent。CLI を入れたり消したりしても、
  // Yuru を起動し直すまでは探し直さない。
  private installed: InstalledAgent[] | null = null;
  // 探している途中の結果。同時に頼まれても、ログインシェルの起動は 1 回で済ませる。
  private finding: Promise<InstalledAgent[]> | null = null;

  constructor(services: { errors: Errors }) {
    this.errors = services.errors;
  }

  // すべての provider の agent。
  list(): Agent[] {
    return Object.values(agents);
  }

  get(provider: AgentId): Agent {
    return getAgent(provider);
  }

  // インストールされている agent。ログインシェルが途中で失敗したら、確かめられなかった
  // agent は入っていないものとして扱い、失敗を error center に残す。失敗した回の結果は
  // 覚えず、次に頼まれたときに探し直す。
  listInstalled(): Promise<InstalledAgent[]> {
    if (this.installed !== null) {
      return Promise.resolve(this.installed);
    }
    this.finding ??= this.findInstalled().finally(() => {
      this.finding = null;
    });
    return this.finding;
  }

  private async findInstalled(): Promise<InstalledAgent[]> {
    const allAgents = this.list();
    const { found, error } = await resolveCommandPaths(allAgents.map((agent) => agent.command));
    const installed = allAgents.flatMap((agent) => {
      const command = found.get(agent.command);
      return command === undefined ? [] : [{ agent, command }];
    });
    if (error === null) {
      this.installed = installed;
    } else {
      this.errors.recordAppWarning(this.errors.toAppError(error, { command: "login shell" }));
    }
    return installed;
  }
}
