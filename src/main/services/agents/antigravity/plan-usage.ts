import type { PlanUsageWindow } from "../agent.js";
import type { PlanUsage } from "../agent.js";
import os from "os";
import { execAllowingFailure, isExitCode } from "../../../infra/exec.js";
import { createCommandEnv, type ResolvedCommand } from "../../../infra/command-paths.js";

const TIMEOUT_MS = 15_000;
const AUTH_REQUIRED_PATTERN = /authentication required/i;
const GEMINI_BUCKET_IDS = new Set(["gemini-5h", "gemini-weekly"]);
const GEMINI_GROUP_NAME = "Gemini Models";

// agy は `agy --print /usage --output-format json` でアカウントのクォータを返す。
// モデルを呼び出さず、トークン消費も会話作成もせずにバックエンドへ問い合わせる。
//
// Antigravity は複数のクォータグループ（Gemini Models、Claude and GPT models、
// Gemini 4 Argon）を返すが、Yuru は現状 provider ごとに 5h/7d の 1 組だけを表示するため、
// 主となる Gemini Models グループを選ぶ。
export async function loadAntigravityPlanUsage(command: ResolvedCommand): Promise<PlanUsage> {
  const { stdout: raw, error } = await execAllowingFailure(
    command.path,
    ["--print", "/usage", "--output-format", "json"],
    os.tmpdir(),
    {
      env: createCommandEnv(command),
      timeoutMs: TIMEOUT_MS,
    },
  );
  if (error) {
    // agy には認証状態だけを確認するサブコマンドがないため、未ログイン時の終了コードと
    // メッセージで切り分ける。
    if (isExitCode(error, 1) && AUTH_REQUIRED_PATTERN.test(error.message)) {
      return { state: "logged-out" };
    }
    throw error;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error("agy /usage did not return valid JSON");
  }
  if (!isRecord(payload)) {
    throw new Error("agy /usage returned a non-object response");
  }
  if (payload.status !== "SUCCESS") {
    throw new Error(`agy /usage failed with status ${String(payload.status)}`);
  }
  const commandPayload = payload.command;
  if (!isRecord(commandPayload) || commandPayload.name !== "usage") {
    throw new Error("agy /usage response is missing command.usage payload");
  }
  const data = commandPayload.data;
  if (!isRecord(data) || !Array.isArray(data.groups)) {
    throw new Error("agy /usage response has no quota groups");
  }
  if (data.groups.length === 0) {
    return { state: "no-plan-limits" };
  }

  const group = findGeminiGroup(data.groups);
  if (!group) {
    throw new Error("agy /usage response does not contain a Gemini quota group");
  }

  return {
    state: "ok",
    fiveHour: findBucketWindow(group.buckets, "5h"),
    weekly: findBucketWindow(group.buckets, "weekly"),
  };
}

interface QuotaGroup {
  name: string;
  buckets: unknown[];
}

function findGeminiGroup(groups: readonly unknown[]): QuotaGroup | null {
  const parsedGroups = groups.flatMap((group) => {
    if (!isRecord(group) || typeof group.name !== "string" || !Array.isArray(group.buckets)) {
      return [];
    }
    return [{ name: group.name, buckets: group.buckets }];
  });

  // 表示名の細かな変更で壊れないよう既知の Gemini バケット ID での一致を優先し、
  // 見つからなければグループ表示名にフォールバックする。
  return (
    parsedGroups.find((group) =>
      group.buckets.some(
        (bucket) =>
          isRecord(bucket) && typeof bucket.id === "string" && GEMINI_BUCKET_IDS.has(bucket.id),
      ),
    ) ??
    parsedGroups.find((group) => group.name === GEMINI_GROUP_NAME) ??
    null
  );
}

function findBucketWindow(buckets: readonly unknown[], window: string): PlanUsageWindow | null {
  for (const bucket of buckets) {
    if (!isRecord(bucket) || bucket.window !== window) {
      continue;
    }
    if (
      typeof bucket.remaining_fraction !== "number" ||
      !Number.isFinite(bucket.remaining_fraction)
    ) {
      throw new Error(`agy /usage ${window} bucket has no remaining_fraction`);
    }
    return {
      usedPercent: clampPercent((1 - bucket.remaining_fraction) * 100),
      resetsAt: typeof bucket.reset_time === "string" ? parseEpochMs(bucket.reset_time) : null,
    };
  }
  return null;
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function parseEpochMs(value: string): number | null {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
