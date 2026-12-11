import fs from "node:fs";
import path from "node:path";
import type {
  FullConfig,
  FullResult,
  Reporter,
  Suite,
  TestCase,
  TestResult,
} from "playwright/test/reporter";
import { formatExecCountReport, summarizeExecLog, type ExecCountSummary } from "./exec-count.js";

const SNAPSHOT_PATH = path.resolve(process.cwd(), "test/e2e/exec-counts.json");

function listAllE2eTestFiles(testDir: string): Set<string> {
  const files = new Set<string>();
  for (const entry of fs.readdirSync(testDir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      files.add(path.resolve(testDir, entry.name));
    }
  }
  return files;
}

function readBaseline(): ExecCountSummary | null {
  if (!fs.existsSync(SNAPSHOT_PATH)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(SNAPSHOT_PATH, "utf8")) as ExecCountSummary;
}

// E2E 全体を通して main が起動した外部コマンド（src/main/infra/exec.ts 経由）を集計する。
// リトライで失敗した試行のログは除外し、通った試行だけを集める。
export default class ExecCountReporter implements Reporter {
  private readonly passedAttempts = new Map<string, number>();
  private isFullSuite = false;

  onBegin(config: FullConfig, suite: Suite): void {
    const project = config.projects[0];
    if (!project || project.repeatEach > 1) {
      return;
    }
    const allFiles = listAllE2eTestFiles(project.testDir);
    const scheduledFiles = new Set(
      suite.allTests().map((testCase) => path.resolve(testCase.location.file)),
    );
    this.isFullSuite =
      allFiles.size > 0 &&
      scheduledFiles.size === allFiles.size &&
      [...allFiles].every((file) => scheduledFiles.has(file));
  }

  onTestEnd(testCase: TestCase, result: TestResult): void {
    if (result.status === "passed") {
      this.passedAttempts.set(testCase.id, result.retry);
    }
  }

  onEnd(result: FullResult): void {
    const logDir = process.env.YURU_E2E_EXEC_LOG_DIR;
    if (!logDir) {
      return;
    }
    try {
      if (this.passedAttempts.size === 0) {
        return;
      }
      const contents: string[] = [];
      for (const [testId, retry] of this.passedAttempts) {
        const logPath = path.join(logDir, `${testId}__retry-${retry}.jsonl`);
        if (fs.existsSync(logPath)) {
          contents.push(fs.readFileSync(logPath, "utf8"));
        }
      }
      const actual = summarizeExecLog(contents);

      if (this.isFullSuite && result.status === "passed") {
        const baseline = readBaseline();
        if (process.env.UPDATE_EXEC_COUNTS === "1") {
          fs.writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(actual, null, 2)}\n`);
          console.log(
            formatExecCountReport(actual, baseline, {
              heading: "E2E exec counts (updated test/e2e/exec-counts.json):",
            }),
          );
          return;
        }
        console.log(
          formatExecCountReport(actual, baseline, {
            heading: baseline
              ? "E2E exec counts (vs test/e2e/exec-counts.json):"
              : "E2E exec counts (no baseline; run UPDATE_EXEC_COUNTS=1 npm run test:e2e to save):",
          }),
        );
        return;
      }

      console.log(
        formatExecCountReport(actual, null, {
          heading: `E2E exec counts (partial run: ${this.passedAttempts.size} passed tests):`,
        }),
      );
    } finally {
      fs.rmSync(logDir, { recursive: true, force: true });
    }
  }
}
