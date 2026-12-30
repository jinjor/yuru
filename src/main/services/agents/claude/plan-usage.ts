import type { PlanUsageWindow } from "../agent.js";
import type { PlanUsage } from "../agent.js";
import os from "os";
import { execAllowingFailure, isExitCode, runWithChildProcess } from "../../../infra/exec.js";
import { readJsonLines } from "../../../infra/json-lines.js";
import { createCommandEnv, type ResolvedCommand } from "../../../infra/command-paths.js";

const REQUEST_ID = "yuru-plan-usage";
const TIMEOUT_MS = 10_000;

export async function loadClaudePlanUsage(command: ResolvedCommand): Promise<PlanUsage> {
  const usage = await requestUsage(command);
  if (!isRecord(usage) || typeof usage.rate_limits_available !== "boolean") {
    throw new Error("claude get_usage did not report rate_limits_available");
  }
  if (!usage.rate_limits_available) {
    return (await isLoggedIn(command)) ? { state: "no-plan-limits" } : { state: "logged-out" };
  }
  const rateLimits = usage.rate_limits;
  if (!isRecord(rateLimits)) {
    throw new Error("claude get_usage reported available rate limits without a body");
  }
  return {
    state: "ok",
    fiveHour: parseUsageWindow(rateLimits.five_hour),
    weekly: parseUsageWindow(rateLimits.seven_day),
  };
}

async function requestUsage(command: ResolvedCommand): Promise<unknown> {
  return runWithChildProcess(
    command.path,
    [
      "--print",
      "--safe-mode",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--verbose",
    ],
    os.tmpdir(),
    { env: createCommandEnv(command), timeoutMs: TIMEOUT_MS },
    (child) =>
      new Promise<unknown>((resolve, reject) => {
        readJsonLines(
          child.stdout,
          (message) => {
            if (!isRecord(message) || message.type !== "control_response") {
              return;
            }
            const response = message.response;
            if (!isRecord(response) || response.request_id !== REQUEST_ID) {
              return;
            }
            if (response.subtype !== "success") {
              reject(new Error(`claude get_usage failed: ${String(response.error)}`));
              return;
            }
            resolve(response.response);
          },
          reject,
        );
        child.stdin.write(
          `${JSON.stringify({
            type: "control_request",
            request_id: REQUEST_ID,
            request: { subtype: "get_usage" },
          })}\n`,
        );
      }),
  );
}

async function isLoggedIn(command: ResolvedCommand): Promise<boolean> {
  const { stdout, error } = await execAllowingFailure(
    command.path,
    ["auth", "status", "--json"],
    os.tmpdir(),
    { env: createCommandEnv(command), timeoutMs: TIMEOUT_MS },
  );
  if (error && !isExitCode(error, 1)) {
    throw error;
  }
  const status: unknown = JSON.parse(stdout);
  if (!isRecord(status) || typeof status.loggedIn !== "boolean") {
    throw new Error("claude auth status did not report loggedIn");
  }
  return status.loggedIn;
}

function parseUsageWindow(raw: unknown): PlanUsageWindow | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (!isRecord(raw) || typeof raw.utilization !== "number") {
    throw new Error("claude rate limit window has no utilization");
  }
  return {
    usedPercent: raw.utilization,
    resetsAt: typeof raw.resets_at === "string" ? parseEpochMs(raw.resets_at) : null,
  };
}

function parseEpochMs(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
