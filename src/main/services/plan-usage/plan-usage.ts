import type { ProviderPlanUsage } from "../../../shared/plan-usage.js";
import type { Agents, InstalledAgent } from "../agents/index.js";
import type { Errors } from "../errors/index.js";

export class PlanUsage {
  private readonly errors: Errors;
  private readonly agents: Agents;
  // 最後に取れた一覧。まだ取れていなければ空。
  private planUsages: ProviderPlanUsage[] = [];
  private shuttingDown = false;

  constructor(services: { errors: Errors; agents: Agents }) {
    this.errors = services.errors;
    this.agents = services.agents;
  }

  getPlanUsages(): ProviderPlanUsage[] {
    return this.planUsages;
  }

  // アプリ終了時に呼ぶ。以後は取得を始めない。取得の途中の CLI は、終了処理が infra で
  // まとめて止める。
  stopForShutdown(): void {
    this.shuttingDown = true;
  }

  // インストールされている provider の利用状況を並列に取得する。
  async loadPlanUsages(): Promise<ProviderPlanUsage[]> {
    if (this.shuttingDown) {
      return this.planUsages;
    }
    const installed = await this.agents.listInstalled();
    // 終了処理に入った後に取得を始めると、起動した CLI を止める人がいなくなる。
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
        // 未ログインとプラン外は「そういう状態である」だけなのでエラーにしない。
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
