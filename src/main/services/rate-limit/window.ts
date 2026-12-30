import type { PlanUsageWindow, ProviderPlanUsage } from "../../../shared/plan-usage.js";

const EXHAUSTED_PERCENT = 100;

function listPlanUsageWindows(usage: ProviderPlanUsage): PlanUsageWindow[] {
  if (usage.state !== "ok") {
    return [];
  }
  return [usage.fiveHour, usage.weekly].flatMap((window) => (window === null ? [] : [window]));
}

type RateLimitExhaustion = { kind: "available" } | { kind: "exhausted"; resetsAt: number | null };

export function getRateLimitExhaustion(usage: ProviderPlanUsage): RateLimitExhaustion {
  const exhausted = listPlanUsageWindows(usage).filter(
    (window) => window.usedPercent >= EXHAUSTED_PERCENT,
  );
  if (exhausted.length === 0) {
    return { kind: "available" };
  }
  const resetsAt = exhausted.map((window) => window.resetsAt);
  if (resetsAt.includes(null)) {
    return { kind: "exhausted", resetsAt: null };
  }
  return { kind: "exhausted", resetsAt: Math.max(...resetsAt.map((at) => at ?? 0)) };
}

export function isRateLimitResetDue(resetsAt: number | null, now: number): boolean {
  return resetsAt !== null && now >= resetsAt;
}

export function computeNextResetDelayMs(
  resetsAt: readonly (number | null)[],
  now: number,
): number | null {
  const known = resetsAt.flatMap((at) => (at === null ? [] : [at]));
  if (known.length === 0) {
    return null;
  }
  const remaining = Math.min(...known) - now;
  return Math.max(0, remaining);
}
