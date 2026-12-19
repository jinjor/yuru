import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from "playwright/types/testReporter";
import { REAL_PROVIDER_E2E_FILES } from "./exec-count.js";
import {
  checkRenderCounts,
  compareRenderCounts,
  DEFAULT_RENDER_COUNT_TOLERANCE,
  formatRenderCountReport,
  increasesByTest,
  parseRenderCountSnapshot,
  sumRenderCounts,
  summarizeRenderLog,
  updateRenderCountSnapshot,
  type RenderCountEntry,
  type RenderCountIncrease,
  type RenderCountMetric,
  type RenderCountSnapshot,
  type RenderCountTolerance,
} from "./render-count.js";

const DEFAULT_SNAPSHOT_PATH = path.resolve(process.cwd(), "test/e2e/render-counts.json");
const SNAPSHOT_CHANGED_MESSAGE =
  "test/e2e/render-counts.json differs from HEAD. First, review the diff for anything unexpected. Then commit it as is with the change you tested.";
const EXCLUDED_FILE_NAMES = new Set<string>(REAL_PROVIDER_E2E_FILES);

function listSnapshotTargetFiles(testDir: string): Set<string> {
  const files = new Set<string>();
  for (const entry of fs.readdirSync(testDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".test.ts") && !EXCLUDED_FILE_NAMES.has(entry.name)) {
      files.add(path.resolve(testDir, entry.name));
    }
  }
  return files;
}

function testKey(testDir: string, testCase: TestCase): string {
  const titles = [testCase.title];
  for (let suite: Suite | undefined = testCase.parent; suite?.type === "describe"; suite = suite.parent) {
    titles.unshift(suite.title);
  }
  const file = path.relative(testDir, testCase.location.file).split(path.sep).join("/");
  return [file, ...titles].join(" › ");
}

function readHeadBaseline(repoRoot: string, snapshotPath: string): RenderCountSnapshot | null {
  const relativePath = path.relative(repoRoot, snapshotPath).split(path.sep).join("/");
  let raw: string;
  try {
    raw = execFileSync("git", ["show", `HEAD:${relativePath}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    if ((error as { status?: number }).status === 128) {
      return null;
    }
    throw error;
  }
  return parseRenderCountSnapshot(raw);
}

function readWorktreeSnapshot(snapshotPath: string): RenderCountSnapshot | null {
  if (!fs.existsSync(snapshotPath)) {
    return null;
  }
  return parseRenderCountSnapshot(fs.readFileSync(snapshotPath, "utf8"));
}

// E2E 中に renderer で起きた React の commit 数とコンポーネント再描画数を、テストごとに数える。
// exec-counts.json と同じく実プロバイダ応答待ちのテストは除外し、通った試行だけを集計して
// HEAD と比較する。
export default class RenderCountReporter implements Reporter {
  private readonly repoRoot: string;
  private readonly snapshotPath: string;
  private readonly tolerance: RenderCountTolerance;
  private readonly passedTargetTests = new Map<string, { key: string; retry: number }>();
  private testDir = "";
  private targetFiles = new Set<string>();
  private readonly scheduledTargetTests = new Map<string, string>();
  private isFullRun = false;
  private isEnabled = false;

  constructor(options?: {
    repoRoot?: string;
    snapshotPath?: string;
    tolerance?: RenderCountTolerance;
  }) {
    this.repoRoot = options?.repoRoot ?? process.cwd();
    this.snapshotPath = options?.snapshotPath ?? DEFAULT_SNAPSHOT_PATH;
    this.tolerance = options?.tolerance ?? DEFAULT_RENDER_COUNT_TOLERANCE;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    const project = config.projects[0];
    if (!project || project.repeatEach > 1) {
      return;
    }
    this.isEnabled = true;
    this.testDir = project.testDir;
    this.targetFiles = listSnapshotTargetFiles(project.testDir);
    const scheduledFiles = new Set<string>();
    for (const testCase of suite.allTests()) {
      const file = path.resolve(testCase.location.file);
      scheduledFiles.add(file);
      if (this.targetFiles.has(file)) {
        this.scheduledTargetTests.set(testCase.id, testKey(this.testDir, testCase));
      }
    }
    this.isFullRun =
      this.targetFiles.size > 0 && [...this.targetFiles].every((file) => scheduledFiles.has(file));
  }

  onTestEnd(testCase: TestCase, result: TestResult): void {
    const key = this.scheduledTargetTests.get(testCase.id);
    if (result.status === "passed" && key !== undefined) {
      this.passedTargetTests.set(testCase.id, { key, retry: result.retry });
    }
  }

  onEnd(_result: FullResult): Promise<{ status?: FullResult["status"] } | undefined> | void {
    const logDir = process.env.YURU_E2E_RENDER_LOG_DIR;
    if (!logDir) {
      return;
    }
    try {
      if (!this.isEnabled || this.passedTargetTests.size === 0) {
        return;
      }
      const actualByTest = this.readPassedCounts(logDir);
      const baseline = readHeadBaseline(this.repoRoot, this.snapshotPath);
      const comparison = compareRenderCounts(actualByTest, baseline);

      let snapshotChanged = false;
      if (!process.env.CI) {
        const next = updateRenderCountSnapshot(
          readWorktreeSnapshot(this.snapshotPath) ?? baseline,
          actualByTest,
          this.isFullRun ? new Set(this.scheduledTargetTests.values()) : null,
        );
        fs.writeFileSync(this.snapshotPath, `${JSON.stringify(next, null, 2)}\n`);
        snapshotChanged = !isDeepStrictEqual(next, baseline);
      }

      const failedCount = this.scheduledTargetTests.size - this.passedTargetTests.size;
      const notCompared = [
        comparison.newTests.length > 0 ? `${comparison.newTests.length} without baseline` : "",
        failedCount > 0 ? `${failedCount} not passed` : "",
      ].filter((part) => part !== "");
      const scope = `${comparison.comparedTests.length} tests compared${notCompared.length > 0 ? `; ${notCompared.join(", ")}` : ""}`;

      if (baseline === null || comparison.comparedTests.length === 0) {
        console.log(
          formatRenderCountReport(sumRenderCounts(Object.values(actualByTest)), null, {
            heading: `E2E render counts (no baseline in HEAD:test/e2e/render-counts.json; ${scope}):`,
          }),
        );
        if (snapshotChanged) {
          console.log(SNAPSHOT_CHANGED_MESSAGE);
        }
        return;
      }

      const check = checkRenderCounts(comparison.actual, comparison.baseline, this.tolerance);
      const increases = new Map<RenderCountMetric, RenderCountIncrease[]>(
        check.violations.map((violation) => [
          violation.target,
          increasesByTest(actualByTest, baseline, comparison.comparedTests, violation.target),
        ]),
      );
      console.log(
        formatRenderCountReport(comparison.actual, comparison.baseline, {
          heading: `E2E render counts (vs HEAD:test/e2e/render-counts.json; ${scope}):`,
          violations: check.violations,
          increases,
        }),
      );
      if (snapshotChanged) {
        console.log(SNAPSHOT_CHANGED_MESSAGE);
      }
      if (!check.ok) {
        return Promise.resolve({ status: "failed" });
      }
      return;
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  }

  private readPassedCounts(logDir: string): Record<string, RenderCountEntry> {
    const actualByTest: Record<string, RenderCountEntry> = {};
    for (const [testId, { key, retry }] of this.passedTargetTests) {
      const logPath = path.join(logDir, `${testId}__retry-${retry}.jsonl`);
      const contents = fs.existsSync(logPath) ? [fs.readFileSync(logPath, "utf8")] : [];
      actualByTest[key] = summarizeRenderLog(contents);
    }
    return actualByTest;
  }
}
