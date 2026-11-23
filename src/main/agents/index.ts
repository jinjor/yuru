// agents の外から使えるのは、このモジュールが export するものだけ。
// agent CLI ごとの知識は main/agents の中に閉じ込める。
export type { Agent, LaunchRequest, PendingSession, PlanUsage, WorktreeContext } from "./agent.js";
export { resolveCommandPaths, type ResolvedAgentCommand } from "./command.js";
export { stopPlanUsageProcesses } from "./plan-usage-io.js";
export { exhaustedUntil, isRateLimitResetDue, nextResetDelayMs } from "./rate-limit-window.js";
export { agents, getAgent } from "./registry.js";
export type { WorktreeSessionHint } from "./session-detection.js";
