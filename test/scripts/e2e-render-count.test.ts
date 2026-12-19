import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  FullConfig,
  FullResult,
  Suite,
  TestCase,
  TestResult,
} from "playwright/types/testReporter";
import { test, vi, type TestContext } from "vitest";
import {
  checkRenderCounts,
  compareRenderCounts,
  formatRenderCountReport,
  increasesByTest,
  parseRenderCountSnapshot,
  summarizeRenderLog,
  updateRenderCountSnapshot,
} from "../e2e/render-count.ts";
import RenderCountReporter from "../e2e/render-count-reporter.ts";

test("summarizeRenderLog はリロードや複数起動分のログを合算する", () => {
  const log = [
    JSON.stringify({ commits: 5, renders: 80 }),
    JSON.stringify({ commits: 12, renders: 210 }),
  ].join("\n");
  assert.deepEqual(summarizeRenderLog([log]), { commits: 17, renders: 290 });
  assert.deepEqual(summarizeRenderLog([]), { commits: 0, renders: 0 });
});

test("parseRenderCountSnapshot は壊れた JSON や負数を弾く", () => {
  assert.equal(parseRenderCountSnapshot("not json"), null);
  assert.equal(parseRenderCountSnapshot(JSON.stringify({ tests: { a: { commits: -1, renders: 0 } } })), null);
  assert.deepEqual(
    parseRenderCountSnapshot(JSON.stringify({ tests: { "a.test.ts › t": { commits: 3, renders: 20 } } })),
    { tests: { "a.test.ts › t": { commits: 3, renders: 20 } } },
  );
});

test("checkRenderCounts は小さな揺れを許容し、構造的な増加を検知する", () => {
  const baseline = { commits: 200, renders: 4000 };
  assert.deepEqual(checkRenderCounts({ commits: 215, renders: 4200 }, baseline), {
    ok: true,
    violations: [],
  });
  const check = checkRenderCounts({ commits: 250, renders: 4600 }, baseline);
  assert.equal(check.ok, false);
  assert.deepEqual(
    check.violations.map((v) => v.target),
    ["commits", "renders"],
  );
});

test("compareRenderCounts・increasesByTest・updateRenderCountSnapshot が部分実行と全件実行を正しく扱う", () => {
  const baseline = {
    tests: {
      "a.test.ts › first": { commits: 10, renders: 100 },
      "b.test.ts › second": { commits: 20, renders: 200 },
    },
  };
  const actual = {
    "a.test.ts › first": { commits: 14, renders: 160 },
    "c.test.ts › added": { commits: 5, renders: 50 },
  };
  const comparison = compareRenderCounts(actual, baseline);
  assert.deepEqual(comparison.comparedTests, ["a.test.ts › first"]);
  assert.deepEqual(comparison.newTests, ["c.test.ts › added"]);
  assert.deepEqual(comparison.actual, { commits: 14, renders: 160 });
  assert.deepEqual(comparison.baseline, { commits: 10, renders: 100 });

  assert.deepEqual(increasesByTest(actual, baseline, comparison.comparedTests, "renders"), [
    { test: "a.test.ts › first", baseline: 100, actual: 160 },
  ]);

  // 部分実行では未実行のテストを残す。
  const partial = updateRenderCountSnapshot(baseline, actual, null);
  assert.deepEqual(Object.keys(partial.tests), [
    "a.test.ts › first",
    "b.test.ts › second",
    "c.test.ts › added",
  ]);

  // 全件実行では消えたテストを落とす。
  const full = updateRenderCountSnapshot(
    baseline,
    actual,
    new Set(["a.test.ts › first", "c.test.ts › added"]),
  );
  assert.deepEqual(Object.keys(full.tests), ["a.test.ts › first", "c.test.ts › added"]);
});

test("formatRenderCountReport は差分と超過内訳を整形する", () => {
  const baseline = { commits: 10, renders: 100 };
  const actual = { commits: 40, renders: 300 };
  const check = checkRenderCounts(actual, baseline);
  const report = formatRenderCountReport(actual, baseline, {
    heading: "E2E render counts:",
    violations: check.violations,
    increases: new Map([
      ["commits", [{ test: "a.test.ts › t", baseline: 10, actual: 40 }]],
      ["renders", [{ test: "a.test.ts › t", baseline: 100, actual: 300 }]],
    ]),
  });
  assert.match(report, /commits: 10 -> 40 \(\+30\)/);
  assert.match(report, /renders: 100 -> 300 \(\+200\)/);
  assert.match(report, /EXCEEDED renders/);
  assert.match(report, /a\.test\.ts › t: 100 -> 300 \(\+200\)/);
});

test("RenderCountReporter は HEAD の render-counts.json と比べて更新し、閾値超過で失敗を返す", async (ctx: TestContext) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-render-reporter-"));
  const testDir = path.join(repoDir, "test", "e2e");
  const snapshotPath = path.join(testDir, "render-counts.json");
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-render-logs-"));
  ctx.onTestFinished(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
    fs.rmSync(logDir, { recursive: true, force: true });
    delete process.env.YURU_E2E_RENDER_LOG_DIR;
  });

  fs.mkdirSync(testDir, { recursive: true });
  const testFile = path.join(testDir, "sample.test.ts");
  fs.writeFileSync(testFile, "");
  fs.writeFileSync(
    snapshotPath,
    `${JSON.stringify({ tests: { "sample.test.ts › sample": { commits: 10, renders: 100 } } }, null, 2)}\n`,
  );
  execFileSync("git", ["init", "-q"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-q", "-m", "baseline"], { cwd: repoDir });

  fs.writeFileSync(
    path.join(logDir, "t1__retry-0.jsonl"),
    `${JSON.stringify({ commits: 10, renders: 500 })}\n`,
  );
  process.env.YURU_E2E_RENDER_LOG_DIR = logDir;

  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    const reporter = new RenderCountReporter({ repoRoot: repoDir, snapshotPath });
    const fakeTest = {
      id: "t1",
      title: "sample",
      location: { file: testFile, line: 1, column: 1 },
      parent: { type: "file", title: "sample.test.ts" },
    } as unknown as TestCase;
    const fakeSuite = { allTests: () => [fakeTest] } as unknown as Suite;
    const fakeConfig = { projects: [{ testDir, repeatEach: 1 }] } as unknown as FullConfig;

    reporter.onBegin(fakeConfig, fakeSuite);
    reporter.onTestEnd(fakeTest, { status: "passed", retry: 0 } as TestResult);
    const result = await reporter.onEnd({ status: "passed" } as FullResult);

    assert.deepEqual(result, { status: "failed" });
    const updated = JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as {
      tests: Record<string, { commits: number; renders: number }>;
    };
    assert.deepEqual(updated.tests["sample.test.ts › sample"], { commits: 10, renders: 500 });
    const output = logSpy.mock.calls.map((args) => args.join(" ")).join("\n");
    assert.match(output, /EXCEEDED renders/);
    assert.match(output, /render-counts\.json differs from HEAD/);
  } finally {
    logSpy.mockRestore();
  }
});
