import assert from "node:assert/strict";
import { test } from "vitest";

import {
  getRateLimitExhaustion,
  isRateLimitResetDue,
  computeNextResetDelayMs,
} from "../../../../src/main/services/rate-limit/window.ts";
import type { PlanUsageWindow, ProviderPlanUsage } from "../../../../src/shared/plan-usage.ts";

function ok({
  fiveHour = null,
  weekly = null,
}: { fiveHour?: PlanUsageWindow | null; weekly?: PlanUsageWindow | null } = {}): ProviderPlanUsage {
  return { provider: "codex", state: "ok", fiveHour, weekly, fetchedAt: 0 };
}

function window(usedPercent: number, resetsAt: number | null = null): PlanUsageWindow {
  return { usedPercent, resetsAt };
}

test("a provider below every limit is not exhausted", () => {
  assert.deepEqual(getRateLimitExhaustion(ok({ fiveHour: window(99), weekly: window(40) })), {
    kind: "available",
  });
});

test("waits for the last of the exhausted windows to reset", () => {
  // どちらか 1 つでも埋まっていればリクエストは通らない。
  assert.deepEqual(
    getRateLimitExhaustion(ok({ fiveHour: window(100, 10_000), weekly: window(100, 90_000) })),
    { kind: "exhausted", resetsAt: 90_000 },
  );
});

test("ignores the reset time of a window that is not exhausted", () => {
  assert.deepEqual(
    getRateLimitExhaustion(ok({ fiveHour: window(100, 10_000), weekly: window(40, 90_000) })),
    { kind: "exhausted", resetsAt: 10_000 },
  );
});

test("reports an exhausted window with no reset time as unknown", () => {
  assert.deepEqual(getRateLimitExhaustion(ok({ weekly: window(100, null) })), {
    kind: "exhausted",
    resetsAt: null,
  });
});

test("a provider that reports no usage is not exhausted", () => {
  assert.deepEqual(getRateLimitExhaustion({ provider: "claude", state: "logged-out" }), {
    kind: "available",
  });
});

test("does not treat lower utilization as a reset before the scheduled time", () => {
  const resetsAt = 90_000;
  assert.deepEqual(getRateLimitExhaustion(ok({ fiveHour: window(98, resetsAt) })), {
    kind: "available",
  });
  assert.equal(isRateLimitResetDue(resetsAt, 89_999), false);
});

test("treats the scheduled time itself as the reset", () => {
  assert.equal(isRateLimitResetDue(90_000, 90_000), true);
});

test("does not infer a reset when its time is unknown", () => {
  assert.equal(isRateLimitResetDue(null, 90_000), false);
});

test("waits until the earliest reset among the waiting sessions", () => {
  assert.equal(computeNextResetDelayMs([90_000, 30_000], 10_000), 20_000);
});

test("runs reset handling immediately when the reset time has already passed", () => {
  assert.equal(computeNextResetDelayMs([5_000], 10_000), 0);
});

test("does not schedule anything when no session is waiting", () => {
  assert.equal(computeNextResetDelayMs([], 10_000), null);
});

test("does not schedule anything when no reset time is known", () => {
  assert.equal(computeNextResetDelayMs([null, null], 10_000), null);
});
