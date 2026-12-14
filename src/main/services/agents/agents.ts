import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Agent } from "./agent.js";
import type { AgentId } from "../../../shared/agents.js";
import { resolveCommandPaths, type ResolvedCommand } from "../../infra/command-paths.js";
import type { Errors } from "../errors/index.js";
import { agents, getAgent } from "./registry.js";
import {
  findSessionsRelatedToWorktrees,
  type SessionRelatedToWorktree,
} from "./sessions-related-to-worktrees.js";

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
  listAgents(): Agent[] {
    return Object.values(agents);
  }

  getAgent(provider: AgentId): Agent {
    return getAgent(provider);
  }

  // worktree ごとの、それに関係するセッション。作業ディレクトリが worktree の中にあるか、会話の中で
  // worktree のパスに触れているもの。関係が強い順に並ぶ。
  findSessionsRelatedToWorktrees(
    worktreePaths: readonly string[],
  ): Promise<Map<string, SessionRelatedToWorktree[]>> {
    return findSessionsRelatedToWorktrees(this.listAgents(), worktreePaths);
  }

  // Yuru の skill を、どの agent の session からも使えるように置く。毎回上書きして、
  // 動いている Yuru の API と skill の世代をそろえる。
  async installYuruSkill(sourceSkillPath: string): Promise<void> {
    await Promise.all([
      installStandardSkill("yuru", sourceSkillPath),
      ...this.listAgents().flatMap((agent) =>
        agent.installYuruSkill ? [agent.installYuruSkill(sourceSkillPath)] : [],
      ),
    ]);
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
    const allAgents = this.listAgents();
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

// Agent Skills の仕様が決めている、クライアントをまたいで共有する user 単位の置き場所に置く。
async function installStandardSkill(name: string, sourceSkillPath: string): Promise<void> {
  const skillDir = path.join(os.homedir(), ".agents", "skills", name);
  await fs.promises.mkdir(skillDir, { recursive: true });
  await fs.promises.copyFile(sourceSkillPath, path.join(skillDir, "SKILL.md"));
}
