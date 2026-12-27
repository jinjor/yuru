import type { PlanUsage } from "../agent.js";
import os from "os";
import { exec } from "../../../infra/exec.js";
import { createCommandEnv, type ResolvedCommand } from "../../../infra/command-paths.js";

const TIMEOUT_MS = 10_000;

export async function loadDevinPlanUsage(command: ResolvedCommand): Promise<PlanUsage> {
  const output = await exec(command.path, ["auth", "status"], os.tmpdir(), {
    env: createCommandEnv(command),
    timeoutMs: TIMEOUT_MS,
  });
  if (/not logged in/i.test(output)) {
    return { state: "logged-out" };
  }
  if (/logged in/i.test(output)) {
    return { state: "unavailable" };
  }
  throw new Error("devin auth status returned an unreadable response");
}
