import type { RateLimitStopMark } from "../rate-limit-stop.js";

export function classifyCodexRolloutLine(line: string): RateLimitStopMark | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(entry) || entry.type !== "event_msg" || !isRecord(entry.payload)) {
    return null;
  }
  const payload = entry.payload;
  if (
    payload.type === "task_complete" &&
    isRecord(payload.error) &&
    payload.error.codex_error_info === "usage_limit_exceeded"
  ) {
    return "stopped";
  }
  return payload.type === "task_started" ? "moved-on" : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
