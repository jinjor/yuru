import type { ProviderPlanUsage } from "../../../shared/usage.js";
import type { SessionProvider } from "../../../shared/sessions.js";
import {
  stopPlanUsageProcesses,
  type PlanUsage,
  type ResolvedAgentCommand,
} from "../../agents/index.js";
import { recordAppWarning } from "../../errors/center.js";
import { toAppError } from "../../errors/app-error.js";

// ウィンドウがフォーカスされている間だけ動くプラン利用状況のポーリング。
// 1 tick で「ログインシェルに 3 provider のパスを解決させる → 見つかった provider を
// 並列に取得する」を行う。5 時間枠は実作業で数分のうちに数 % 動くので 60 秒間隔。
const TICK_INTERVAL_MS = 60_000;

interface PlanUsageMonitorDeps {
  listProviders(): { provider: SessionProvider; command: string }[];
  resolveCommandPaths(commands: readonly string[]): Promise<Map<string, ResolvedAgentCommand>>;
  loadPlanUsage(provider: SessionProvider, command: ResolvedAgentCommand): Promise<PlanUsage>;
  planUsageChanged(usages: ProviderPlanUsage[]): void;
}

export class PlanUsageMonitor {
  private readonly deps: PlanUsageMonitorDeps;
  // 最後に取れた一覧。まだ取れていなければ空。
  private planUsages: ProviderPlanUsage[] = [];
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private shuttingDown = false;

  constructor(deps: PlanUsageMonitorDeps) {
    this.deps = deps;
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

  // 一覧が空だと新規セッションを開始できないので、フォーカスが無くても起動時に
  // 1 回だけ取る。定期取得は始めない。
  async refreshOnce(): Promise<void> {
    await this.tick();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // アプリ終了時に呼ぶ。取得中の CLI が終わるまで待ってから返るので、これを待ってから
  // 終了すれば CLI は残らない。特に kimi はサーバとして起動するため、残ると常駐し続ける。
  async stopForShutdown(): Promise<void> {
    this.stop();
    this.shuttingDown = true;
    await stopPlanUsageProcesses();
  }

  private async tick(): Promise<void> {
    if (this.ticking) {
      return;
    }
    this.ticking = true;
    try {
      const providers = this.deps.listProviders();
      let commands: Map<string, ResolvedAgentCommand>;
      try {
        commands = await this.deps.resolveCommandPaths(
          providers.map((provider) => provider.command),
        );
      } catch (error) {
        // ログインシェルが起動しないのは想定外。ここで空の一覧を push すると
        // 「どの provider も入っていない」ことになり、セッションを開始できなくなる。
        // 前回の一覧を残したいので、この tick は何も push せずに終える。
        recordAppWarning(toAppError(error, { command: "login shell" }));
        return;
      }
      // 終了処理に入った後に取得を始めると、起動した CLI を止める人がいなくなる。
      if (this.shuttingDown) {
        return;
      }
      // 見つからなかった provider は結果に入れない。「一覧に居ない = 入っていない」
      // として、利用状況の行にも新規セッションの選択肢にも出さない。
      const installed = providers.flatMap((provider) => {
        const command = commands.get(provider.command);
        return command === undefined ? [] : [{ ...provider, resolved: command }];
      });
      this.planUsages = await Promise.all(installed.map((entry) => this.loadOne(entry)));
      this.deps.planUsageChanged(this.planUsages);
    } finally {
      this.ticking = false;
    }
  }

  private async loadOne(entry: {
    provider: SessionProvider;
    command: string;
    resolved: ResolvedAgentCommand;
  }): Promise<ProviderPlanUsage> {
    const provider = entry.provider;
    try {
      const usage = await this.deps.loadPlanUsage(provider, entry.resolved);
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
      recordAppWarning(toAppError(error, { command: entry.command }));
      return { provider, state: "failed" };
    }
  }
}
