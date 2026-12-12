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
  checkExecCountSnapshot,
  formatExecCountReport,
  normalizeExecCommand,
  summarizeExecLog,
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

test("checkExecCountSnapshot は減少とポーリング程度の小さな増加を許容する", () => {
  const baseline = {
    total: 1000,
    commands: { "git rev-parse": 500, "git status": 100, "git ls-files": 30 },
  };
  const withinMargin = {
    total: 1010,
    commands: { "git rev-parse": 510, "git status": 105, "git ls-files": 34 },
  };
  assert.deepEqual(checkExecCountSnapshot(withinMargin, baseline), {
    ok: true,
    violations: [],
  });

  const decreased = {
    total: 800,
    commands: { "git rev-parse": 400, "git status": 50 },
  };
  assert.deepEqual(checkExecCountSnapshot(decreased, baseline), {
    ok: true,
    violations: [],
  });
});

test("checkExecCountSnapshot は合計・コマンド別・新規コマンドの上限超えを検出する", () => {
  const baseline = {
    total: 1000,
    commands: { "git rev-parse": 500, "git status": 100 },
  };
  const regressed = {
    total: 1040,
    commands: { "git rev-parse": 500, "git status": 110, "git merge-base": 6 },
  };
  const result = checkExecCountSnapshot(regressed, baseline);
  assert.equal(result.ok, false);
  assert.deepEqual(result.violations, [
    { target: "total", baseline: 1000, actual: 1040, allowedMax: 1030 },
    { target: "git status", baseline: 100, actual: 110, allowedMax: 105 },
    { target: "git merge-base", baseline: 0, actual: 6, allowedMax: 5 },
  ]);
});

test("formatExecCountReport はベースライン差分と上限超過メッセージを表示する", () => {
  const report = formatExecCountReport(
    { total: 5, commands: { "git status": 3, rg: 2 } },
    { total: 4, commands: { "git status": 3, "git diff": 1 } },
    {
      heading: "E2E exec counts:",
      violations: [{ target: "rg", baseline: 0, actual: 2, allowedMax: 1 }],
    },
  );
  assert.match(report, /total: 4 -> 5 \(\+1\)/);
  assert.match(report, /git status: 3 -> 3$/m);
  assert.match(report, /rg: 0 -> 2 \(\+2\)/);
  assert.match(report, /git diff: 1 -> 0 \(-1\)/);
  assert.match(report, /EXCEEDED rg: 0 -> 2 \(\+2, allowed <= 1\)/);
  assert.match(report, /test\/e2e\/exec-counts\.json has been updated/);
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

function createRepoFixture(
  t: TestContext,
  headBaseline: { total: number; commands: Record<string, number> } | null,
) {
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

function runReporterOnce(
  t: TestContext,
  fixture: { repoRoot: string; testDir: string; snapshotPath: string },
  options: {
    localCmds: string[][];
    providerCmds?: string[][];
    ci?: boolean;
  },
) {
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-exec-logs-"));
  writeExecLines(logDir, "local-1", 0, options.localCmds);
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

  const localTest = {
    id: "local-1",
    location: { file: path.join(fixture.testDir, "smoke.test.ts"), line: 1, column: 1 },
  } as TestCase;
  const providerTest = {
    id: "provider-1",
    location: { file: path.join(fixture.testDir, "provider-session.test.ts"), line: 1, column: 1 },
  } as TestCase;

  const reporter = new ExecCountReporter({
    repoRoot: fixture.repoRoot,
    snapshotPath: fixture.snapshotPath,
  });
  reporter.onBegin(
    { projects: [{ testDir: fixture.testDir, repeatEach: 1 }] } as unknown as FullConfig,
    { allTests: () => [localTest, providerTest] } as unknown as Suite,
  );
  reporter.onTestEnd(localTest, { status: "passed", retry: 0 } as TestResult);
  if (options.providerCmds) {
    reporter.onTestEnd(providerTest, { status: "passed", retry: 0 } as TestResult);
  }

  const endResult = reporter.onEnd({ status: "passed" } as FullResult);
  const output = logSpy.mock.calls.map((c) => String(c[0])).join("\n");
  logSpy.mockRestore();
  return { endResult, output };
}

test("ExecCountReporter は実プロバイダを除外してスナップショットを上書きし、HEAD 比で上限超えなら再実行しても失敗する", async (t) => {
  const fixture = createRepoFixture(t, { total: 2, commands: { "git status": 2 } });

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
  assert.deepEqual(JSON.parse(fs.readFileSync(fixture.snapshotPath, "utf8")), {
    total: 3,
    commands: { "git status": 2, "git diff": 1 },
  });

  // 上限超えはワークツリーを上書きしつつ失敗する
  const failRun1 = runReporterOnce(t, fixture, {
    localCmds: Array.from({ length: 10 }, () => ["git", "status"]),
  });
  assert.deepEqual(await failRun1.endResult, { status: "failed" });
  assert.match(failRun1.output, /EXCEEDED git status: 2 -> 10/);
  assert.deepEqual(JSON.parse(fs.readFileSync(fixture.snapshotPath, "utf8")), {
    total: 10,
    commands: { "git status": 10 },
  });

  // 上書きされた後にそのまま再実行しても、HEAD 基準なので引き続き失敗する
  const failRun2 = runReporterOnce(t, fixture, {
    localCmds: Array.from({ length: 10 }, () => ["git", "status"]),
  });
  assert.deepEqual(await failRun2.endResult, { status: "failed" });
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
  assert.deepEqual(JSON.parse(fs.readFileSync(initialFixture.snapshotPath, "utf8")), {
    total: 2,
    commands: { "git diff": 1, "git status": 1 },
  });

  const ciFixture = createRepoFixture(t, { total: 2, commands: { "git status": 2 } });
  const ciRun = runReporterOnce(t, ciFixture, {
    localCmds: [
      ["git", "status"],
      ["git", "status"],
      ["git", "diff"],
    ],
    ci: true,
  });
  assert.equal(await ciRun.endResult, undefined);
  assert.deepEqual(JSON.parse(fs.readFileSync(ciFixture.snapshotPath, "utf8")), {
    total: 2,
    commands: { "git status": 2 },
  });
});
