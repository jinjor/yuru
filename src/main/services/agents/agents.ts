import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Agent } from "./agent.js";
import type { AgentId } from "../../../shared/agents.js";
import { resolveCommandPaths, type ResolvedCommand } from "../../infra/command-paths.js";
import type { Errors } from "../errors/index.js";
import { agents, getAgent } from "./registry.js";

export interface InstalledAgent {
  agent: Agent;
  command: ResolvedCommand;
}

export class Agents {
  private readonly errors: Errors;
  private installed: InstalledAgent[] | null = null;
  private finding: Promise<InstalledAgent[]> | null = null;

  constructor(services: { errors: Errors }) {
    this.errors = services.errors;
  }

  listAgents(): Agent[] {
    return Object.values(agents);
  }

  getAgent(provider: AgentId): Agent {
    return getAgent(provider);
  }

  async installYuruSkill(sourceSkillPath: string): Promise<void> {
    await Promise.all([
      installStandardSkill("yuru", sourceSkillPath),
      ...this.listAgents().flatMap((agent) =>
        agent.installYuruSkill ? [agent.installYuruSkill(sourceSkillPath)] : [],
      ),
    ]);
  }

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
      this.errors.recordAppWarning(this.errors.formatAppError(error, { command: "login shell" }));
    }
    return installed;
  }
}

async function installStandardSkill(name: string, sourceSkillPath: string): Promise<void> {
  const skillDir = path.join(os.homedir(), ".agents", "skills", name);
  await fs.promises.mkdir(skillDir, { recursive: true });
  await fs.promises.copyFile(sourceSkillPath, path.join(skillDir, "SKILL.md"));
}
