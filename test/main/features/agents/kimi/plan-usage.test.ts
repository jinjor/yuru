import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

import { loadKimiPlanUsage } from "../../../../../src/main/features/agents/kimi/plan-usage.ts";

// 本物の kimi の代わりに、`kimi web` と同じくローカルサーバを立てて URL を出す CLI。
// /api/v1/oauth/usage は usage を返す。
async function loadWithUsage(t: TestContext, usage: unknown) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "yuru-kimi-plan-usage-test-"));
  t.onTestFinished(() => rm(dir, { recursive: true, force: true }));
  const commandPath = path.join(dir, "kimi");
  await writeFile(
    commandPath,
    `#!/usr/bin/env node
const http = require("node:http");
const responses = {
  "/api/v1/auth": { code: 0, data: { managed_provider: { name: "kimi" } } },
  "/api/v1/oauth/usage": { code: 0, data: ${JSON.stringify(usage)} },
};
const server = http.createServer((request, response) => {
  response.setHeader("content-type", "application/json");
  response.end(JSON.stringify(responses[request.url] ?? {}));
});
server.listen(0, "127.0.0.1", () => {
  console.log("http://127.0.0.1:" + server.address().port + "/#token=test-token");
});
`,
  );
  await chmod(commandPath, 0o755);
  return loadKimiPlanUsage({ path: commandPath, pathEnv: process.env.PATH ?? "" });
}

test("limits の中から 5 時間枠を window の長さで見つける", async (t) => {
  const fiveHour = {
    window: { duration: 5, unit: "hour" },
    used: 6,
    limit: 100,
    reset_at: "2026-09-05T04:37:59.075132Z",
  };
  const weekly = {
    window: { duration: 1, unit: "week" },
    used: 73,
    limit: 100,
    reset_at: "2026-09-05T15:37:59.075132Z",
  };

  const usage = await loadWithUsage(t, { kind: "ok", limits: [weekly, fiveHour], summary: weekly });

  assert.deepEqual(usage, {
    state: "ok",
    fiveHour: { usedPercent: 6, resetsAt: Date.parse(fiveHour.reset_at) },
    weekly: { usedPercent: 73, resetsAt: Date.parse(weekly.reset_at) },
  });
});

test("5 時間枠が無い、または形を読めないときは null", async (t) => {
  const limitsCases = [
    [{ window: { duration: 1, unit: "week" }, used: 1, limit: 100 }],
    // 窓の長さが違う枠は拾わない。
    [{ window: { duration: 5, unit: "minute" }, used: 1, limit: 100 }],
    // window を持たない形 (旧レスポンスなど) は読めないので無いものとして扱う。
    [{ label: "5h limit", used: 6, limit: 100 }],
    [],
    null,
  ];

  for (const limits of limitsCases) {
    const usage = await loadWithUsage(t, { kind: "ok", limits });
    assert.deepEqual(usage, { state: "ok", fiveHour: null, weekly: null }, JSON.stringify(limits));
  }
});
