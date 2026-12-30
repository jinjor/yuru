import type { AgentId } from "../../../shared/agents.js";
import type { ProviderPlanUsage } from "../../../shared/plan-usage.js";
import type { RateLimitStop } from "../../../shared/rate-limit.js";
import type { Agents } from "../agents/index.js";
import type { PlanUsage } from "../plan-usage/index.js";
import type { TerminalRuntimes } from "../terminal-runtimes/index.js";
import { getRateLimitExhaustion, isRateLimitResetDue, computeNextResetDelayMs } from "./window.js";

const RATE_LIMIT_RESUME_INPUT = "continue";
const RATE_LIMIT_CHECK_INTERVAL_MS = 5000;

interface RateLimitEvents {
  onStopsChanged(): void;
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
    if (exhaustion.kind === "exhausted" && !isRateLimitResetDue(exhaustion.resetsAt, now)) {
      resetsAtByProvider.set(usage.provider, exhaustion.resetsAt);
    }
  }
  return resetsAtByProvider;
}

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
    this.events.onStopsChanged();
    this.scheduleReset();
  }

  stopWatchingRateLimits(): void {
    if (this.checkTimer !== null) {
      clearInterval(this.checkTimer);
      this.checkTimer = null;
    }
    this.stops.clear();
    this.events.onStopsChanged();
    this.scheduleReset();
  }

  private removeStop(terminalRuntimeId: string): void {
    if (!this.stops.delete(terminalRuntimeId)) {
      return;
    }
    this.events.onStopsChanged();
    this.scheduleReset();
  }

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
      if (!this.stops.has(terminalRuntimeId) && runningSessions.has(terminalRuntimeId)) {
        this.stops.set(terminalRuntimeId, stop);
      }
    }
    this.events.onStopsChanged();
    this.scheduleReset();
    await this.resumeResetStops(reset);
  }

  private scheduleReset(): void {
    if (this.resetTimer !== null) {
      clearTimeout(this.resetTimer);
      this.resetTimer = null;
    }
    if (this.checkTimer === null) {
      return;
    }
    const delay = computeNextResetDelayMs(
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
    this.events.onStopsChanged();
    this.scheduleReset();
    await this.resumeResetStops(reset);
  }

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
