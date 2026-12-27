import type { ProviderPlanUsage } from "../../../shared/plan-usage.js";
import type { Agents, InstalledAgent } from "../agents/index.js";
import type { Errors } from "../errors/index.js";

export class PlanUsage {
  private readonly errors: Errors;
  private readonly agents: Agents;
  private planUsages: ProviderPlanUsage[] = [];
  private shuttingDown = false;

  constructor(services: { errors: Errors; agents: Agents }) {
    this.errors = services.errors;
    this.agents = services.agents;
  }

  getPlanUsages(): ProviderPlanUsage[] {
    return this.planUsages;
  }

  stopForShutdown(): void {
    this.shuttingDown = true;
  }

  async loadPlanUsages(): Promise<ProviderPlanUsage[]> {
    if (this.shuttingDown) {
      return this.planUsages;
    }
    const installed = await this.agents.listInstalled();
    if (this.shuttingDown) {
      return this.planUsages;
    }
    this.planUsages = await Promise.all(installed.map((entry) => this.loadOne(entry)));
    return this.planUsages;
  }

  private async loadOne({ agent, command }: InstalledAgent): Promise<ProviderPlanUsage> {
    const provider = agent.id;
    try {
      const usage = await agent.loadPlanUsage(command);
      if (usage.state !== "ok") {
        return { provider, state: usage.state };
      }
      return {
        provider,
        state: "ok",
        fiveHour: usage.fiveHour,
        weekly: usage.weekly,
        fetchedAt: Date.now(),
      };
    } catch (error) {
      this.errors.recordAppWarning(this.errors.formatAppError(error, { command: agent.command }));
      return { provider, state: "failed" };
    }
  }
}
