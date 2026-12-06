import type { SessionProvider } from "../../../shared/sessions.js";
import type { ProviderPlanUsage } from "../../../shared/plan-usage.js";
import type { Agent } from "./agent.js";
import { resolveCommandPaths, type ResolvedAgentCommand } from "./command.js";
import { exhaustedUntil, isRateLimitResetDue, nextResetDelayMs } from "./rate-limit-window.js";
import { agents, getAgent } from "./registry.js";

// agent CLI ごとの知識の入口。provider ごとの agent、CLI の場所の解決、rate limit の窓の計算。
export class Agents {
  // すべての provider の agent。
  list(): Agent[] {
    return Object.values(agents);
  }

  get(provider: SessionProvider): Agent {
    return getAgent(provider);
  }

  resolveCommandPaths(commands: readonly string[]): Promise<Map<string, ResolvedAgentCommand>> {
    return resolveCommandPaths(commands);
  }

  exhaustedUntil(usage: ProviderPlanUsage): number | null | undefined {
    return exhaustedUntil(usage);
  }

  isRateLimitResetDue(resetsAt: number | null, now: number): boolean {
    return isRateLimitResetDue(resetsAt, now);
  }

  nextResetDelayMs(resetsAt: readonly (number | null)[], now: number): number | null {
    return nextResetDelayMs(resetsAt, now);
  }
}
