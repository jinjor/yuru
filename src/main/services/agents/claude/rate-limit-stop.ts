import type { RateLimitStopMark } from "../rate-limit-stop.js";

export function classifyClaudeTranscriptLine(line: string): RateLimitStopMark | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isRecord(entry)) {
    return null;
  }
  if (
    entry.isApiErrorMessage === true &&
    entry.error === "rate_limit" &&
    entry.apiErrorStatus === 429
  ) {
    return "stopped";
  }
  if (
    (entry.type === "user" || entry.type === "assistant") &&
    typeof entry.timestamp === "string"
  ) {
    return "moved-on";
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
