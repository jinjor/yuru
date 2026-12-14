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
  checkExecCounts,
  compareExecCounts,
  formatExecCountReport,
  increasesByTest,
  normalizeExecCommand,
  parseExecCountSnapshot,
  summarizeExecLog,
  updateExecCountSnapshot,
} from "../e2e/exec-count.ts";
import ExecCountReporter from "../e2e/exec-count-reporter.ts";

test("normalizeExecCommand は git / gh のサブコマンドとバイナリ名に丸める", () => {
  assert.equal(normalizeExecCommand("git", ["-C", "/repo", "status", "--porcelain"]), "git status");
  assert.equal(
    normalizeExecCommand("/usr/bin/git", [
      "-c",
      "core.quotepath=false",
      "worktree",
      "list",
      "--porcelain",
    ]),
    "git worktree list",
  );
  assert.equal(
    normalizeExecCommand("git", ["--no-pager", "worktree", "add", "/tmp/wt", "feat"]),
    "git worktree add",
  );
  assert.equal(normalizeExecCommand("gh", ["api", "graphql"]), "gh api");
  assert.equal(normalizeExecCommand("/opt/homebrew/bin/rg", ["--json", "foo"]), "rg");
  assert.equal(normalizeExecCommand("lsof", ["-n"]), "lsof");
});

test("summarizeExecLog は複数ログを合算して件数降順で返す", () => {
  const logA = [
    JSON.stringify({ cmd: "git", args: ["-C", "/a", "status"] }),
    JSON.stringify({ cmd: "git", args: ["worktree", "list"] }),
  ].join("\n");
  const logB = [
    JSON.stringify({ cmd: "git", args: ["status", "-z"] }),
    JSON.stringify({ cmd: "/bin/rg", args: ["--files"] }),
  ].join("\n");

  const summary = summarizeExecLog([logA, logB]);
  assert.deepEqual(summary, {
    total: 4,
    commands: {
      "git status": 2,
      "git worktree list": 1,
      rg: 1,
    },
  });
});

test("checkExecCounts は減少とポーリング程度の小さな増加を許容する", () => {
  const baseline = {
    total: 1000,
    commands: { "git rev-parse": 500, "git status": 100, "git ls-files": 30 },
  };
  const withinMargin = {
    total: 1010,
    commands: { "git rev-parse": 510, "git status": 105, "git ls-files": 34 },
  };
  assert.deepEqual(checkExecCounts(withinMargin, baseline), {
    ok: true,
    violations: [],
  });

  const decreased = {
    total: 800,
    commands: { "git rev-parse": 400, "git status": 50 },
  };
  assert.deepEqual(checkExecCounts(decreased, baseline), {
    ok: true,
    violations: [],
  });
});

test("checkExecCounts は合計・コマンド別・新規コマンドの上限超えを検出する", () => {
  const baseline = {
    total: 1000,
    commands: { "git rev-parse": 500, "git status": 100 },
  };
  const regressed = {
    total: 1040,
    commands: { "git rev-parse": 500, "git status": 110, "git merge-base": 6 },
  };
  const result = checkExecCounts(regressed, baseline);
  assert.equal(result.ok, false);
  assert.deepEqual(result.violations, [
    { target: "total", baseline: 1000, actual: 1040, allowedMax: 1030 },
    { target: "git status", baseline: 100, actual: 110, allowedMax: 105 },
    { target: "git merge-base", baseline: 0, actual: 6, allowedMax: 5 },
  ]);
});

test("compareExecCounts は基準値のあるテストだけを合計して比べる", () => {
  const comparison = compareExecCounts(
    {
      "a.test.ts › a": { "git status": 3 },
      "b.test.ts › b": { "git status": 1, rg: 2 },
      "c.test.ts › new": { "git diff": 9 },
    },
    {
      tests: {
        "a.test.ts › a": { "git status": 2 },
        "b.test.ts › b": { "git status": 1, rg: 1 },
        "d.test.ts › failed": { "git status": 50 },
      },
    },
  );
  assert.deepEqual(comparison, {
    comparedTests: ["a.test.ts › a", "b.test.ts › b"],
    newTests: ["c.test.ts › new"],
    actual: { total: 6, commands: { "git status": 4, rg: 2 } },
    baseline: { total: 4, commands: { "git status": 3, rg: 1 } },
  });
});

test("increasesByTest は増えたテストを増えた数の多い順に返す", () => {
  const actual = {
    "a › a": { "git status": 3 },
    "b › b": { "git status": 7, rg: 1 },
    "c › c": { "git status": 1 },
  };
  const baseline = {
    tests: {
      "a › a": { "git status": 2 },
      "b › b": { "git status": 2 },
      "c › c": { "git status": 4 },
    },
  };
  const compared = ["a › a", "b › b", "c › c"];
  assert.deepEqual(increasesByTest(actual, baseline, compared, "git status"), [
    { test: "b › b", baseline: 2, actual: 7 },
    { test: "a › a", baseline: 2, actual: 3 },
  ]);
  assert.deepEqual(increasesByTest(actual, baseline, compared, "total"), [
    { test: "b › b", baseline: 2, actual: 8 },
    { test: "a › a", baseline: 2, actual: 3 },
  ]);
});

test("updateExecCountSnapshot は通ったテストを上書きし、通らなかったテストの値を残す", () => {
  const previous = {
    tests: { "a › a": { "git status": 2 }, "b › failed": { rg: 4 }, "c › removed": { rg: 1 } },
  };
  const actual = { "a › a": { rg: 1, "git status": 5 }, "d › new": { "git diff": 1 } };

  assert.deepEqual(updateExecCountSnapshot(previous, actual, null), {
    tests: {
      "a › a": { "git status": 5, rg: 1 },
      "b › failed": { rg: 4 },
      "c › removed": { rg: 1 },
      "d › new": { "git diff": 1 },
    },
  });
  // 全体を流したときは、流したテストに無いものを落とす。
  assert.deepEqual(
    updateExecCountSnapshot(previous, actual, new Set(["a › a", "b › failed", "d › new"])),
    {
      tests: {
        "a › a": { "git status": 5, rg: 1 },
        "b › failed": { rg: 4 },
        "d › new": { "git diff": 1 },
      },
    },
  );
});

test("parseExecCountSnapshot はテストごとの形でなければ基準値なしにする", () => {
  assert.deepEqual(parseExecCountSnapshot('{"tests":{"a › a":{"rg":1}}}'), {
    tests: { "a › a": { rg: 1 } },
  });
  assert.equal(parseExecCountSnapshot('{"total":1,"commands":{"rg":1}}'), null);
});

test("formatExecCountReport はベースライン差分と上限超過メッセージを表示する", () => {
  const report = formatExecCountReport(
    { total: 5, commands: { "git status": 3, rg: 2 } },
    { total: 4, commands: { "git status": 3, "git diff": 1 } },
    {
      heading: "E2E exec counts:",
      violations: [{ target: "rg", baseline: 0, actual: 2, allowedMax: 1 }],
      increases: new Map([["rg", [{ test: "smoke.test.ts › opens", baseline: 0, actual: 2 }]]]),
    },
  );
  assert.match(report, /total: 4 -> 5 \(\+1\)/);
  assert.match(report, /git status: 3 -> 3$/m);
  assert.match(report, /rg: 0 -> 2 \(\+2\)/);
  assert.match(report, /git diff: 1 -> 0 \(-1\)/);
  assert.match(report, /EXCEEDED rg: 0 -> 2 \(\+2, allowed <= 1\)/);
  assert.match(report, /^    smoke\.test\.ts › opens: 0 -> 2 \(\+2\)$/m);
});

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return env;
}

function git(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, env: cleanGitEnv(), stdio: "ignore" });
}

function writeExecLines(logDir: string, testId: string, retry: number, cmds: string[][]): void {
  const lines = cmds.map(([cmd, ...args]) => JSON.stringify({ cmd, args }));
  fs.writeFileSync(path.join(logDir, `${testId}__retry-${retry}.jsonl`), `${lines.join("\n")}\n`);
}

type Snapshot = { tests: Record<string, Record<string, number>> };

const LOCAL_KEY = "smoke.test.ts › opens";
const OTHER_KEY = "smoke.test.ts › closes";

function createRepoFixture(t: TestContext, headBaseline: Snapshot | null) {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-exec-reporter-"));
  const testDir = path.join(repoRoot, "test/e2e");
  const snapshotPath = path.join(testDir, "exec-counts.json");
  fs.mkdirSync(testDir, { recursive: true });
  fs.writeFileSync(path.join(testDir, "smoke.test.ts"), "");
  fs.writeFileSync(path.join(testDir, "provider-session.test.ts"), "");

  git(repoRoot, ["init"]);
  git(repoRoot, ["config", "user.email", "test@example.com"]);
  git(repoRoot, ["config", "user.name", "Test"]);
  if (headBaseline) {
    fs.writeFileSync(snapshotPath, `${JSON.stringify(headBaseline, null, 2)}\n`);
  }
  git(repoRoot, ["add", "."]);
  git(repoRoot, ["-c", "commit.gpgsign=false", "commit", "-m", "init"]);

  t.onTestFinished(() => {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  });

  return { repoRoot, testDir, snapshotPath };
}

function fakeTest(id: string, file: string, title: string): TestCase {
  return {
    id,
    title,
    location: { file, line: 1, column: 1 },
    parent: { type: "file" },
  } as unknown as TestCase;
}

function runReporterOnce(
  t: TestContext,
  fixture: { repoRoot: string; testDir: string; snapshotPath: string },
  options: {
    localCmds: string[][];
    // 指定すると、smoke.test.ts のもう 1 つのテストがこの命令で通る。null なら落ちる。
    otherCmds?: string[][] | null;
    providerCmds?: string[][];
    ci?: boolean;
  },
) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-exec-logs-"));
  writeExecLines(logDir, "local-1", 0, options.localCmds);
  if (options.otherCmds) {
    writeExecLines(logDir, "local-2", 1, options.otherCmds);
  }
  if (options.providerCmds) {
    writeExecLines(logDir, "provider-1", 0, options.providerCmds);
  }

  const prevLogDir = process.env.YURU_E2E_EXEC_LOG_DIR;
  const prevCi = process.env.CI;
  process.env.YURU_E2E_EXEC_LOG_DIR = logDir;
  if (options.ci) {
    process.env.CI = "1";
  } else {
    delete process.env.CI;
  }
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  t.onTestFinished(() => {
    logSpy.mockRestore();
    if (prevLogDir === undefined) {
      delete process.env.YURU_E2E_EXEC_LOG_DIR;
    } else {
      process.env.YURU_E2E_EXEC_LOG_DIR = prevLogDir;
    }
    if (prevCi === undefined) {
      delete process.env.CI;
    } else {
      process.env.CI = prevCi;
    }
    fs.rmSync(logDir, { recursive: true, force: true });
  });

  const smokeFile = path.join(fixture.testDir, "smoke.test.ts");
  const localTest = fakeTest("local-1", smokeFile, "opens");
  const otherTest = fakeTest("local-2", smokeFile, "closes");
  const providerTest = fakeTest(
    "provider-1",
    path.join(fixture.testDir, "provider-session.test.ts"),
    "resumes",
  );
  const scheduled = options.otherCmds === undefined ? [localTest] : [localTest, otherTest];

  const reporter = new ExecCountReporter({
    repoRoot: fixture.repoRoot,
    snapshotPath: fixture.snapshotPath,
  });
  reporter.onBegin(
    { projects: [{ testDir: fixture.testDir, repeatEach: 1 }] } as unknown as FullConfig,
    { allTests: () => [...scheduled, providerTest] } as unknown as Suite,
  );
  reporter.onTestEnd(localTest, { status: "passed", retry: 0 } as TestResult);
  if (options.otherCmds === null) {
    reporter.onTestEnd(otherTest, { status: "failed", retry: 0 } as TestResult);
    reporter.onTestEnd(otherTest, { status: "failed", retry: 1 } as TestResult);
  } else if (options.otherCmds) {
    reporter.onTestEnd(otherTest, { status: "failed", retry: 0 } as TestResult);
    reporter.onTestEnd(otherTest, { status: "passed", retry: 1 } as TestResult);
  }
  if (options.providerCmds) {
    reporter.onTestEnd(providerTest, { status: "passed", retry: 0 } as TestResult);
  }

  const endResult = reporter.onEnd({ status: "passed" } as FullResult);
  const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
  logSpy.mockRestore();
  return { endResult, output };
}

function readSnapshot(snapshotPath: string): Snapshot {
  return JSON.parse(fs.readFileSync(snapshotPath, "utf8")) as Snapshot;
}

test("ExecCountReporter は実プロバイダを除外してスナップショットを上書きし、HEAD 比で上限超えなら再実行しても失敗する", async (t) => {
  const fixture = createRepoFixture(t, { tests: { [LOCAL_KEY]: { "git status": 2 } } });

  // 許容範囲内なら通過し、実プロバイダの 50 回は除外されてワークツリーが最新値に更新される
  const okRun = runReporterOnce(t, fixture, {
    localCmds: [
      ["git", "status"],
      ["git", "status"],
      ["git", "diff"],
    ],
    providerCmds: Array.from({ length: 50 }, () => ["git", "status"]),
  });
  assert.equal(await okRun.endResult, undefined);
  assert.deepEqual(readSnapshot(fixture.snapshotPath), {
    tests: { [LOCAL_KEY]: { "git diff": 1, "git status": 2 } },
  });
  assert.match(okRun.output, /exec-counts\.json differs from HEAD/);

  // 上限超えはワークツリーを上書きしつつ失敗し、増えたテストを出す
  const failRun1 = runReporterOnce(t, fixture, {
    localCmds: Array.from({ length: 10 }, () => ["git", "status"]),
  });
  assert.deepEqual(await failRun1.endResult, { status: "failed" });
  assert.match(failRun1.output, /EXCEEDED git status: 2 -> 10/);
  assert.match(failRun1.output, /smoke\.test\.ts › opens: 2 -> 10 \(\+8\)/);
  assert.deepEqual(readSnapshot(fixture.snapshotPath), {
    tests: { [LOCAL_KEY]: { "git status": 10 } },
  });

  // 上書きされた後にそのまま再実行しても、HEAD 基準なので引き続き失敗する
  const failRun2 = runReporterOnce(t, fixture, {
    localCmds: Array.from({ length: 10 }, () => ["git", "status"]),
  });
  assert.deepEqual(await failRun2.endResult, { status: "failed" });
});

test("ExecCountReporter は HEAD と同じ内容に書き戻したときは、扱いを伝えない", async (t) => {
  const fixture = createRepoFixture(t, { tests: { [LOCAL_KEY]: { "git status": 2 } } });

  const run = runReporterOnce(t, fixture, {
    localCmds: [
      ["git", "status"],
      ["git", "status"],
    ],
  });

  assert.equal(await run.endResult, undefined);
  assert.doesNotMatch(run.output, /differs from HEAD/);
});

test("ExecCountReporter は落ちたテストがあっても、通ったテストだけで比べて基準値を更新する", async (t) => {
  const fixture = createRepoFixture(t, {
    tests: { [LOCAL_KEY]: { "git status": 2 }, [OTHER_KEY]: { rg: 3 } },
  });

  // closes が落ちても、opens の増加は検出する。closes の基準値は残る。
  const failedRun = runReporterOnce(t, fixture, {
    localCmds: Array.from({ length: 10 }, () => ["git", "status"]),
    otherCmds: null,
  });
  assert.deepEqual(await failedRun.endResult, { status: "failed" });
  assert.match(failedRun.output, /1 tests compared; 1 not passed/);
  assert.match(failedRun.output, /EXCEEDED git status: 2 -> 10/);
  assert.deepEqual(readSnapshot(fixture.snapshotPath), {
    tests: { [LOCAL_KEY]: { "git status": 10 }, [OTHER_KEY]: { rg: 3 } },
  });

  // 再試行で通ったテストは、通った試行のログを使う。
  const retriedRun = runReporterOnce(t, fixture, {
    localCmds: [
      ["git", "status"],
      ["git", "status"],
    ],
    otherCmds: [["rg"], ["rg"], ["rg"]],
  });
  assert.equal(await retriedRun.endResult, undefined);
  assert.match(retriedRun.output, /2 tests compared/);
});

test("ExecCountReporter は HEAD にベースラインが無い初回は書き出して通過し、CI では書き換えない", async (t) => {
  const initialFixture = createRepoFixture(t, null);
  const initial = runReporterOnce(t, initialFixture, {
    localCmds: [
      ["git", "status"],
      ["git", "diff"],
    ],
    providerCmds: [["git", "rev-parse", "HEAD"]],
  });
  assert.equal(await initial.endResult, undefined);
  assert.match(initial.output, /no baseline/);
  assert.match(initial.output, /total: 2$/m);
  assert.deepEqual(readSnapshot(initialFixture.snapshotPath), {
    tests: { [LOCAL_KEY]: { "git diff": 1, "git status": 1 } },
  });

  const ciBaseline = { tests: { [LOCAL_KEY]: { "git status": 2 } } };
  const ciFixture = createRepoFixture(t, ciBaseline);
  const ciRun = runReporterOnce(t, ciFixture, {
    localCmds: [
      ["git", "status"],
      ["git", "status"],
      ["git", "diff"],
    ],
    ci: true,
  });
  assert.equal(await ciRun.endResult, undefined);
  assert.deepEqual(readSnapshot(ciFixture.snapshotPath), ciBaseline);
  assert.doesNotMatch(ciRun.output, /differs from HEAD/);
});
