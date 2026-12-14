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
import {
  checkExecCounts,
  compareExecCounts,
  DEFAULT_EXEC_COUNT_TOLERANCE,
  formatExecCountReport,
  increasesByTest,
  parseExecCountSnapshot,
  REAL_PROVIDER_E2E_FILES,
  sumExecCounts,
  summarizeExecLog,
  updateExecCountSnapshot,
  type ExecCountIncrease,
  type ExecCountSnapshot,
  type ExecCountTolerance,
} from "./exec-count.js";

const DEFAULT_SNAPSHOT_PATH = path.resolve(process.cwd(), "test/e2e/exec-counts.json");
// exec-counts.json は毎回上書きするので、HEAD と違う内容になったら、その扱いを伝える。
const SNAPSHOT_CHANGED_MESSAGE =
  "test/e2e/exec-counts.json differs from HEAD. First, review the diff for anything unexpected. Then commit it as is with the change you tested.";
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

// exec-counts.json でテストを指す名前。「ファイル › describe › テスト名」。
function testKey(testDir: string, testCase: TestCase): string {
  const titles = [testCase.title];
  for (let suite = testCase.parent; suite.type === "describe"; suite = suite.parent!) {
    titles.unshift(suite.title);
  }
  const file = path.relative(testDir, testCase.location.file).split(path.sep).join("/");
  return [file, ...titles].join(" › ");
}

// コミット前のベースライン（HEAD）を読む。ワークツリー側を上書きしても基準がズレないため、
// リグレッションのまま再実行して勝手に緑になるのを防げる。
function readHeadBaseline(repoRoot: string, snapshotPath: string): ExecCountSnapshot | null {
  const relativePath = path.relative(repoRoot, snapshotPath).split(path.sep).join("/");
  let raw: string;
  try {
    raw = execFileSync("git", ["show", `HEAD:${relativePath}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch (error) {
    // git は、HEAD にまだファイルが無い (初回) と 128 で終わる。
    if ((error as { status?: number }).status === 128) {
      return null;
    }
    throw error;
  }
  return parseExecCountSnapshot(raw);
}

function readWorktreeSnapshot(snapshotPath: string): ExecCountSnapshot | null {
  if (!fs.existsSync(snapshotPath)) {
    return null;
  }
  return parseExecCountSnapshot(fs.readFileSync(snapshotPath, "utf8"));
}

// E2E で main が起動した外部コマンド（src/main/infra/exec.ts 経由）を、テストごと・コマンドごとに
// 数える。実プロバイダ応答待ちを含むテストは除外する。リトライで失敗した試行のログは除外し、
// 通った試行だけを使う。
// 比べるのは、今回通ったテストのうち HEAD の test/e2e/exec-counts.json に基準値があるものだけ。
// その合計がコマンドごとに大きく増えていれば失敗させる。落ちたテストがあっても、通った分は比べられる。
// 通ったテストの値で exec-counts.json を更新し、落ちたテストは前の値を残す。
export default class ExecCountReporter implements Reporter {
  private readonly repoRoot: string;
  private readonly snapshotPath: string;
  private readonly tolerance: ExecCountTolerance;
  // 通ったテストの、テスト ID から exec-counts.json での名前と通った試行の番号。
  private readonly passedTargetTests = new Map<string, { key: string; retry: number }>();
  private testDir = "";
  private targetFiles = new Set<string>();
  private readonly scheduledTargetTests = new Map<string, string>();
  private isFullRun = false;
  private isEnabled = false;

  constructor(options?: {
    repoRoot?: string;
    snapshotPath?: string;
    tolerance?: ExecCountTolerance;
  }) {
    this.repoRoot = options?.repoRoot ?? process.cwd();
    this.snapshotPath = options?.snapshotPath ?? DEFAULT_SNAPSHOT_PATH;
    this.tolerance = options?.tolerance ?? DEFAULT_EXEC_COUNT_TOLERANCE;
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
    // 全体を流したときだけ、消えたテストを exec-counts.json から落とせる。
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
    const logDir = process.env.YURU_E2E_EXEC_LOG_DIR;
    if (!logDir) {
      return;
    }
    try {
      if (!this.isEnabled || this.passedTargetTests.size === 0) {
        return;
      }
      const actualByTest = this.readPassedCounts(logDir);
      const baseline = readHeadBaseline(this.repoRoot, this.snapshotPath);
      const comparison = compareExecCounts(actualByTest, baseline);

      let snapshotChanged = false;
      if (!process.env.CI) {
        const next = updateExecCountSnapshot(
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
          formatExecCountReport(sumExecCounts(Object.values(actualByTest)), null, {
            heading: `E2E exec counts (no baseline in HEAD:test/e2e/exec-counts.json; ${scope}):`,
          }),
        );
        if (snapshotChanged) {
          console.log(SNAPSHOT_CHANGED_MESSAGE);
        }
        return;
      }

      const check = checkExecCounts(comparison.actual, comparison.baseline, this.tolerance);
      const increases = new Map<string, ExecCountIncrease[]>(
        check.violations.map((violation) => [
          violation.target,
          increasesByTest(actualByTest, baseline, comparison.comparedTests, violation.target),
        ]),
      );
      console.log(
        formatExecCountReport(comparison.actual, comparison.baseline, {
          heading: `E2E exec counts (vs HEAD:test/e2e/exec-counts.json; ${scope}):`,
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

  // 通ったテストごとの、コマンドごとの回数。アプリを起動しなかったテストはログが無く、0 回になる。
  private readPassedCounts(logDir: string): Record<string, Record<string, number>> {
    const actualByTest: Record<string, Record<string, number>> = {};
    for (const [testId, { key, retry }] of this.passedTargetTests) {
      const logPath = path.join(logDir, `${testId}__retry-${retry}.jsonl`);
      const contents = fs.existsSync(logPath) ? [fs.readFileSync(logPath, "utf8")] : [];
      actualByTest[key] = summarizeExecLog(contents).commands;
    }
    return actualByTest;
  }
}
