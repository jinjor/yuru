import type { AgentId } from "../../../shared/agents.js";
import type { ProviderPlanUsage } from "../../../shared/plan-usage.js";
import type { RateLimitStop } from "../../../shared/rate-limit.js";
import type { Agents } from "../agents/index.js";
import type { PlanUsage } from "../plan-usage/index.js";
import type { TerminalRuntimes } from "../terminal-runtimes/index.js";
import { getRateLimitExhaustion, isRateLimitResetDue, nextResetDelayMs } from "./window.js";

// rate limit で断られたリクエストの続きを促す入力。直前のリクエストは agent 側の
// 記録に残っているので、何をするかは伝え直さない。
const RATE_LIMIT_RESUME_INPUT = "continue";
// rate limit で止まった session を探す間隔。止まった表示が数秒遅れても困らない。解除時に
// 続きを送るのは、リセット時刻ちょうどに動く別のタイマーが受け持つ。
const RATE_LIMIT_CHECK_INTERVAL_MS = 5000;

interface RateLimitEvents {
  stopsChanged(): void;
}

function collectExhaustedProviders(
  usages: readonly ProviderPlanUsage[],
  now: number,
): Map<AgentId, number | null> {
  const resetsAtByProvider = new Map<AgentId, number | null>();
  for (const usage of usages) {
    if (usage.state !== "ok") {
      continue;
    }
    const exhaustion = getRateLimitExhaustion(usage);
    // 過ぎたリセット時刻と 100% の組み合わせは、provider 側の表示が遅れている状態。
    // 古い停止を作り直さず、未来のリセットか時刻不明の停止だけを新規検出に使う。
    if (exhaustion.kind === "exhausted" && !isRateLimitResetDue(exhaustion.resetsAt, now)) {
      resetsAtByProvider.set(usage.provider, exhaustion.resetsAt);
    }
  }
  return resetsAtByProvider;
}

// rate limit で断られた所で止まっている session の記録と、リセット時刻に続きを実行する予約。
export class RateLimit {
  private readonly stops = new Map<string, RateLimitStop>();
  private resetTimer: ReturnType<typeof setTimeout> | null = null;
  private checkTimer: ReturnType<typeof setInterval> | null;
  private readonly events: RateLimitEvents;
  private readonly services: {
    terminalRuntimes: TerminalRuntimes;
    planUsage: PlanUsage;
    agents: Agents;
  };

  constructor(
    events: RateLimitEvents,
    services: {
      terminalRuntimes: TerminalRuntimes;
      planUsage: PlanUsage;
      agents: Agents;
    },
  ) {
    this.events = events;
    this.services = services;
    this.checkTimer = setInterval(() => {
      void this.refresh();
    }, RATE_LIMIT_CHECK_INTERVAL_MS);
    services.terminalRuntimes.addTerminalRuntimeListener({
      onExited: (terminalRuntimeId) => {
        this.removeStop(terminalRuntimeId);
      },
    });
  }

  getRateLimitStop(terminalRuntimeId: string): RateLimitStop | null {
    return this.stops.get(terminalRuntimeId) ?? null;
  }

  setContinueWhenRateLimitResets(terminalRuntimeId: string, continueWhenReset: boolean): void {
    const stop = this.stops.get(terminalRuntimeId);
    if (
      !stop ||
      (continueWhenReset && stop.resetsAt === null) ||
      stop.continueWhenReset === continueWhenReset
    ) {
      return;
    }
    this.stops.set(terminalRuntimeId, { ...stop, continueWhenReset });
    this.events.stopsChanged();
    this.scheduleReset();
  }

  stopWatchingRateLimits(): void {
    if (this.checkTimer !== null) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
    this.stops.clear();
    this.events.stopsChanged();
    this.scheduleReset();
  }

  private removeStop(terminalRuntimeId: string): void {
    if (!this.stops.delete(terminalRuntimeId)) {
      return;
    }
    this.events.stopsChanged();
    this.scheduleReset();
  }

  // どの session が rate limit で止まっているかを、最後に取れた利用状況で取り直す。停止を
  // 一度見つけた後は、利用率が下がっても解除とは見なさず、記録したリセット時刻まで待つ。
  private async refresh(): Promise<void> {
    if (this.checkTimer === null) {
      return;
    }
    const now = Date.now();
    const reset = this.takeStopsPastReset(now);
    const resetIds = new Set(reset.map(([terminalRuntimeId]) => terminalRuntimeId));
    const resetsAtByProvider = collectExhaustedProviders(
      this.services.planUsage.getPlanUsages(),
      now,
    );

    // agent の記録を読んでいる間にも、チェック操作や解除タイマーで現在の停止記録は
    // 変わりうる。読み始めた時の値を書き戻さず、確認結果だけを後で差分反映する。
    const noLongerStopped = new Set(this.stops.keys());
    const newStops: Array<[string, RateLimitStop]> = [];
    await Promise.all(
      [...this.services.terminalRuntimes.getRunningAgentSessions()].map(
        async ([terminalRuntimeId, runtime]) => {
          const previous = this.stops.get(terminalRuntimeId);
          if (
            resetIds.has(terminalRuntimeId) ||
            (previous === undefined && !resetsAtByProvider.has(runtime.provider))
          ) {
            return;
          }
          const agent = this.services.agents.getAgent(runtime.provider);
          if (!(await agent.isStoppedByRateLimit?.(runtime.agentSessionId))) {
            return;
          }
          if (previous !== undefined) {
            // Map 上の現在値には触れず、チェック中に入った指定をそのまま残す。
            noLongerStopped.delete(terminalRuntimeId);
            return;
          }
          newStops.push([
            terminalRuntimeId,
            {
              provider: runtime.provider,
              resetsAt: resetsAtByProvider.get(runtime.provider) ?? null,
              continueWhenReset: false,
            },
          ]);
        },
      ),
    );

    if (this.checkTimer === null) {
      return;
    }

    for (const terminalRuntimeId of noLongerStopped) {
      this.stops.delete(terminalRuntimeId);
    }
    const runningSessions = this.services.terminalRuntimes.getRunningAgentSessions();
    for (const [terminalRuntimeId, stop] of newStops) {
      // 別の refresh が先に追加していた場合も、その現在値を上書きしない。記録を読んでいる間に
      // 終わった runtime には、停止を残さない。
      if (!this.stops.has(terminalRuntimeId) && runningSessions.has(terminalRuntimeId)) {
        this.stops.set(terminalRuntimeId, stop);
      }
    }
    this.events.stopsChanged();
    this.scheduleReset();
    await this.resumeResetStops(reset);
  }

  // 利用状況の取得とは別に、続きを待っている session の最初の解除時刻へタイマーを張る。
  // provider からその時刻に利用率を取得できなくても、時刻だけで解除処理を進める。
  private scheduleReset(): void {
    if (this.resetTimer !== null) {
      clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
    if (this.checkTimer === null) {
      return;
    }
    const delay = nextResetDelayMs(
      [...this.stops.values()]
        .filter((stop) => stop.continueWhenReset)
        .map((stop) => stop.resetsAt),
      Date.now(),
    );
    if (delay === null) {
      return;
    }
    this.resetTimer = setTimeout(() => {
      this.resetTimer = null;
      void this.handleResetTime();
    }, delay);
  }

  private async handleResetTime(): Promise<void> {
    if (this.checkTimer === null) {
      return;
    }
    const reset = this.takeStopsPastReset(Date.now());
    if (reset.length === 0) {
      this.scheduleReset();
      return;
    }
    this.events.stopsChanged();
    this.scheduleReset();
    await this.resumeResetStops(reset);
  }

  // リセット時刻を過ぎた停止は、送信の成否にかかわらずここで外す。同じ session へ
  // 何度も送らず、指定していなかった session の古い表示も残さないため。
  private takeStopsPastReset(now: number): Array<[string, RateLimitStop]> {
    const reset = [...this.stops.entries()].filter(([, stop]) =>
      isRateLimitResetDue(stop.resetsAt, now),
    );
    for (const [terminalRuntimeId] of reset) {
      this.stops.delete(terminalRuntimeId);
    }
    return reset;
  }

  private async resumeResetStops(reset: ReadonlyArray<[string, RateLimitStop]>): Promise<void> {
    await Promise.all(
      reset
        .filter(([, stop]) => stop.continueWhenReset)
        .map(([terminalRuntimeId, stop]) => this.sendResumeInput(terminalRuntimeId, stop)),
    );
  }

  private async sendResumeInput(terminalRuntimeId: string, stop: RateLimitStop): Promise<void> {
    const runtime = this.services.terminalRuntimes.getRunningAgentSessions().get(terminalRuntimeId);
    if (!runtime) {
      return;
    }
    // 止まっていることが分かったのは最後に記録を読んだ時点なので、その後に人が自分で
    // 続きを始めていることがある。動いているターンに Esc を送ると中断させてしまうため、
    // 送る直前に読み直して、まだ止まったままの時だけ送る。
    const agent = this.services.agents.getAgent(stop.provider);
    if (!(await agent.isStoppedByRateLimit?.(runtime.agentSessionId))) {
      return;
    }
    if (this.checkTimer === null) {
      return;
    }
    await this.services.terminalRuntimes.clearAndSubmitInput(
      terminalRuntimeId,
      RATE_LIMIT_RESUME_INPUT,
    );
  }
}
