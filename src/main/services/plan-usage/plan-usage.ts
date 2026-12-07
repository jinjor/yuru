import type { ProviderPlanUsage } from "../../../shared/plan-usage.js";
import type { Agents, InstalledAgent } from "../agents/index.js";
import type { Errors } from "../errors/index.js";

// ウィンドウがフォーカスされている間だけ動くプラン利用状況のポーリング。
// 1 tick で、インストールされている provider の利用状況を並列に取得する。
// 5 時間枠は実作業で数分のうちに数 % 動くので 60 秒間隔。
const TICK_INTERVAL_MS = 60_000;

interface PlanUsageDeps {
  planUsageChanged(usages: ProviderPlanUsage[]): void;
}

export class PlanUsage {
  private readonly deps: PlanUsageDeps;
  private readonly errors: Errors;
  private readonly agents: Agents;
  // 最後に取れた一覧。まだ取れていなければ空。
  private planUsages: ProviderPlanUsage[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private shuttingDown = false;

  constructor(deps: PlanUsageDeps, services: { errors: Errors; agents: Agents }) {
    this.deps = deps;
    this.errors = services.errors;
    this.agents = services.agents;
  }

  getPlanUsages(): ProviderPlanUsage[] {
    return this.planUsages;
  }

  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);
    void this.tick();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // アプリ終了時に呼ぶ。以後は取得を始めない。取得の途中の CLI は、終了処理が infra で
  // まとめて止める。
  stopForShutdown(): void {
    this.stop();
    this.shuttingDown = true;
  }

  private async tick(): Promise<void> {
    if (this.ticking) {
      return;
    }
    this.ticking = true;
    try {
      const installed = await this.agents.listInstalled();
      // 終了処理に入った後に取得を始めると、起動した CLI を止める人がいなくなる。
      if (this.shuttingDown) {
        return;
      }
      this.planUsages = await Promise.all(installed.map((entry) => this.loadOne(entry)));
      this.deps.planUsageChanged(this.planUsages);
    } finally {
      this.ticking = false;
    }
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
      this.errors.recordAppWarning(this.errors.toAppError(error, { command: agent.command }));
      return { provider, state: "failed" };
    }
  }
}
