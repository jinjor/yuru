import type { PlanUsage } from "../agent.js";
import os from "os";
import { exec } from "../../../infra/exec.js";
import { createCommandEnv, type ResolvedCommand } from "../../../infra/command-paths.js";

const TIMEOUT_MS = 10_000;

// devin にはプラン枠の利用状況を取るローカルエンドポイントがなく、CLI が持つアカウント確認は
// `devin auth status` のみ。どちらの場合も終了コード 0 で "Logged in ..." か
// "Not logged in." を出すため標準出力から判定する。クォータ（日次・週次）自体は存在するが
// 読み取れないため、"no-plan-limits" ではなく "unavailable" を返す。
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
