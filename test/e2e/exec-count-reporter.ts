import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from "playwright/types/testReporter";
import {
  checkExecCountSnapshot,
  DEFAULT_EXEC_COUNT_TOLERANCE,
  formatExecCountReport,
  REAL_PROVIDER_E2E_FILES,
  summarizeExecLog,
  type ExecCountSummary,
  type ExecCountTolerance,
} from "./exec-count.js";

const DEFAULT_SNAPSHOT_PATH = path.resolve(process.cwd(), "test/e2e/exec-counts.json");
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

// コミット前のベースライン（HEAD）を読む。ワークツリー側を上書きしても基準がズレないため、
// リグレッションのまま再実行して勝手に緑になるのを防げる。
function readHeadBaseline(repoRoot: string, snapshotPath: string): ExecCountSummary | null {
  const relativePath = path.relative(repoRoot, snapshotPath).split(path.sep).join("/");
  try {
    const raw = execFileSync("git", ["show", `HEAD:${relativePath}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return JSON.parse(raw) as ExecCountSummary;
  } catch {
    return null;
  }
}

function readAttemptLogs(logDir: string, attempts: ReadonlyMap<string, number>): string[] {
  const contents: string[] = [];
  for (const [testId, retry] of attempts) {
    const logPath = path.join(logDir, `${testId}__retry-${retry}.jsonl`);
    if (fs.existsSync(logPath)) {
      contents.push(fs.readFileSync(logPath, "utf8"));
    }
  }
  return contents;
}

// E2E 全体を通して main が起動した外部コマンド（src/main/infra/exec.ts 経由）を集計する。
// 実プロバイダ応答待ちを含むテストは除外し、ローカル完結 E2E 全体が通ったときに
// 実測値で test/e2e/exec-counts.json を更新しつつ、HEAD の基準値と比べて大きく増えていれば
// 失敗させる。リトライで失敗した試行のログは除外し、通った試行だけを集める。
export default class ExecCountReporter implements Reporter {
  private readonly repoRoot: string;
  private readonly snapshotPath: string;
  private readonly tolerance: ExecCountTolerance;
  private readonly passedAllAttempts = new Map<string, number>();
  private readonly passedTargetAttempts = new Map<string, number>();
  private targetFiles = new Set<string>();
  private scheduledTargetTestIds = new Set<string>();
  private isSnapshotSuite = false;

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
    this.targetFiles = listSnapshotTargetFiles(project.testDir);
    const scheduledFiles = new Set<string>();
    for (const testCase of suite.allTests()) {
      const file = path.resolve(testCase.location.file);
      scheduledFiles.add(file);
      if (this.targetFiles.has(file)) {
        this.scheduledTargetTestIds.add(testCase.id);
      }
    }
    this.isSnapshotSuite =
      this.targetFiles.size > 0 && [...this.targetFiles].every((file) => scheduledFiles.has(file));
  }

  onTestEnd(testCase: TestCase, result: TestResult): void {
    if (result.status === "passed") {
      this.passedAllAttempts.set(testCase.id, result.retry);
      if (this.scheduledTargetTestIds.has(testCase.id)) {
        this.passedTargetAttempts.set(testCase.id, result.retry);
      }
    }
  }

  onEnd(_result: FullResult): Promise<{ status?: FullResult["status"] } | undefined> | void {
    const logDir = process.env.YURU_E2E_EXEC_LOG_DIR;
    if (!logDir) {
      return;
    }
    try {
      if (this.passedAllAttempts.size === 0) {
        return;
      }

      const allTargetTestsPassed =
        this.isSnapshotSuite &&
        this.scheduledTargetTestIds.size > 0 &&
        this.passedTargetAttempts.size === this.scheduledTargetTestIds.size;

      if (allTargetTestsPassed) {
        const actual = summarizeExecLog(readAttemptLogs(logDir, this.passedTargetAttempts));
        const baseline = readHeadBaseline(this.repoRoot, this.snapshotPath);

        if (!process.env.CI) {
          fs.writeFileSync(this.snapshotPath, `${JSON.stringify(actual, null, 2)}\n`);
        }

        if (!baseline) {
          console.log(
            formatExecCountReport(actual, null, {
              heading: `E2E exec counts (saved initial test/e2e/exec-counts.json; ${this.passedTargetAttempts.size} local tests):`,
            }),
          );
          return;
        }

        const check = checkExecCountSnapshot(actual, baseline, this.tolerance);
        console.log(
          formatExecCountReport(actual, baseline, {
            heading: `E2E exec counts (vs HEAD:test/e2e/exec-counts.json; ${this.passedTargetAttempts.size} local tests):`,
            violations: check.violations,
          }),
        );
        if (!check.ok) {
          return Promise.resolve({ status: "failed" });
        }
        return;
      }

      const actual = summarizeExecLog(readAttemptLogs(logDir, this.passedAllAttempts));
      console.log(
        formatExecCountReport(actual, null, {
          heading: `E2E exec counts (partial run: ${this.passedAllAttempts.size} passed tests):`,
        }),
      );
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  }
}
