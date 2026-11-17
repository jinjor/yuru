// agents の外から使えるのは、このモジュールが export するものだけ。
// agent CLI ごとの知識は main/agents の中に閉じ込める。
export type { Agent, LaunchRequest, PendingSession, WorktreeContext } from "./agent.js";
export { resolveCommandPaths } from "./command.js";
export { PlanUsageMonitor } from "./plan-usage-monitor.js";
export { exhaustedUntil, isRateLimitResetDue, nextResetDelayMs } from "./rate-limit-window.js";
export { agents, getAgent } from "./registry.js";
export type { WorktreeSessionHint } from "./session-detection.js";
