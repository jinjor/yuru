import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";

import {
  buildMetricsReport,
  displayWidth,
  reportRepositoryMetrics,
} from "../../scripts/quality/metrics/report.mjs";

const scriptPath = path.resolve("scripts/quality/metrics/report.mjs");

// 各行の縦線 "|" が表示幅ベースで同じ列に揃っていることを確かめる。
function assertVerticalPipesAligned(table: string): void {
  const lines = table.split("\n");
  assert.ok(lines.length >= 3);
  const pipePositions = (line: string): number[] => {
    const positions: number[] = [];
    let width = 0;
    for (const ch of line) {
      if (ch === "|") {
        positions.push(width);
      }
      width += displayWidth(ch);
    }
    return positions;
  };
  const expected = pipePositions(lines[0]);
  assert.equal(expected.length, 5);
  for (const line of lines.slice(1)) {
    assert.deepEqual(pipePositions(line), expected);
  }
}

test("displayWidth は半角を 1、全角を 2 として幅を数える", () => {
  assert.equal(displayWidth("git diff"), 8);
  assert.equal(displayWidth("指標"), 4);
  assert.equal(displayWidth("src の行数"), 10);
  assert.equal(displayWidth("（要記入）"), 10);
});

test("buildMetricsReport は変化が無ければその旨を返す", () => {
  const report = buildMetricsReport({
    codeMetrics: { before: { lines: 100 }, after: { lines: 100 } },
    execCounts: {
      before: { tests: { "a.test.ts › t": { "git diff": 2 } } },
      after: { tests: { "a.test.ts › t": { "git diff": 2 } } },
    },
    renderCounts: {
      before: { tests: { "a.test.ts › t": { commits: 10, renders: 50 } } },
      after: { tests: { "a.test.ts › t": { commits: 10, renders: 50 } } },
    },
  });

  assert.equal(report.rows.length, 0);
  assert.equal(report.table, "指標に変化はありません。");
});

test("buildMetricsReport は渡された備考を行と表に載せ、悪化した指標に備考が無ければ記入を促す", () => {
  const report = buildMetricsReport({
    codeMetrics: {
      before: { files: 1, functions: 1, lines: 2 },
      after: { files: 2, functions: 2, lines: 1 },
    },
    execCounts: {
      before: { tests: { "a.test.ts › t": { "git diff": 100 } } },
      after: { tests: { "a.test.ts › t": { "git diff": 120 } } },
    },
    renderCounts: { before: null, after: null },
    notes: { ファイル数: "新規追加", "E2E実行 / git diff": "差分の取得を追加" },
  });

  assert.deepEqual(
    report.rows.map(({ label, note }) => [label, note]),
    [
      ["ファイル数", "新規追加"],
      ["src の行数", ""],
      ["関数の数", "（要記入）"],
      ["外部コマンド合計", "（要記入）"],
      ["git diff", "差分の取得を追加"],
    ],
  );
  assert.match(report.table, /\| 新規追加 +\|/);
  assertVerticalPipesAligned(report.table);
});

test("buildMetricsReport は higherIsBetter な指標の増減を正しく良悪判定する", () => {
  const report = buildMetricsReport({
    codeMetrics: {
      before: { unitModularity: 0.34, featureModularity: 0.68 },
      after: { unitModularity: 0.35, featureModularity: 0.67 },
    },
    execCounts: { before: null, after: null },
    renderCounts: { before: null, after: null },
  });

  assert.deepEqual(
    report.rows.map(({ label, status }) => ({ label, status })),
    [
      {
        label: "機能・基盤単位のモジュール性（全辺、-0.5〜1、高いほど良い）",
        status: "improved",
      },
      {
        label: "機能間のモジュール性（共通基盤・入口を除く、-0.5〜1、高いほど良い）",
        status: "worsened",
      },
    ],
  );
});

test("buildMetricsReport はパフォーマンス指標を割合表記にし、許容幅を超えた悪化にだけ要記入を付ける", () => {
  const report = buildMetricsReport({
    codeMetrics: {
      before: { directoryModularity: 0.3, lines: 1000, functions: 50 },
      after: { directoryModularity: 0.295, lines: 950, functions: 52 },
    },
    execCounts: {
      before: {
        tests: {
          "a.test.ts › kept": {
            "git diff": 100,
            "git status": 100,
            "git show": 2,
            rg: 10,
          },
          "b.test.ts › removed": { "git diff": 100 },
        },
      },
      after: {
        tests: {
          "a.test.ts › kept": {
            "git diff": 106,
            "git status": 103,
            "git show": 3,
            rg: 8,
            lsof: 6,
          },
          "c.test.ts › added": { "git diff": 200 },
        },
      },
    },
    renderCounts: {
      before: {
        tests: {
          "a.test.ts › kept": { commits: 200, renders: 120000 },
        },
      },
      after: {
        tests: {
          "a.test.ts › kept": { commits: 217, renders: 120500 },
        },
      },
    },
  });

  assertVerticalPipesAligned(report.table);

  assert.deepEqual(
    report.rows.map(({ category, label, change, status }) => ({
      category,
      label,
      change,
      status,
    })),
    [
      {
        category: "品質",
        label: "ディレクトリのモジュール性（-0.5〜1、高いほど良い）",
        change: "0.3 -> 0.295 (-0.005)",
        status: "worsened",
      },
      {
        category: "品質",
        label: "src の行数",
        change: "1,000 -> 950 (-50)",
        status: "improved",
      },
      {
        category: "品質",
        label: "関数の数",
        change: "50 -> 52 (+2)",
        status: "worsened",
      },
      {
        category: "E2E実行",
        label: "外部コマンド合計",
        change: "212 -> 226 (+6.6%)",
        status: "neutral",
      },
      {
        category: "E2E実行",
        label: "git diff",
        change: "100 -> 106 (+6%)",
        status: "worsened",
      },
      {
        category: "E2E実行",
        label: "lsof",
        change: "0 -> 6 (+6)",
        status: "worsened",
      },
      {
        category: "E2E実行",
        label: "git status",
        change: "100 -> 103 (+3%)",
        status: "neutral",
      },
      {
        category: "E2E実行",
        label: "git show",
        change: "2 -> 3 (+50%)",
        status: "neutral",
      },
      {
        category: "E2E実行",
        label: "rg",
        change: "10 -> 8 (-20%)",
        status: "improved",
      },
      {
        category: "E2E描画",
        label: "React コミット回数",
        change: "200 -> 217 (+8.5%)",
        status: "worsened",
      },
      {
        category: "E2E描画",
        label: "React 延べ再描画数",
        change: "120,000 -> 120,500 (+0.4%)",
        status: "neutral",
      },
    ],
  );

  // 悪化した行にだけ （要記入） が入り、許容幅以内の増加と改善の備考欄は空になる。
  const dataLines = report.table.split("\n").slice(2);
  for (let i = 0; i < report.rows.length; i += 1) {
    assert.equal(dataLines[i].includes("（要記入）"), report.rows[i].status === "worsened");
  }
});

test("buildMetricsReport は 0.1% 未満の微小変化や 0 件からの増加を整形する", () => {
  const report = buildMetricsReport({
    codeMetrics: { before: null, after: null },
    execCounts: {
      before: { tests: { "a.test.ts › t": { "git diff": 1000 } } },
      after: { tests: { "a.test.ts › t": { "git diff": 1000, rg: 5 } } },
    },
    renderCounts: {
      before: { tests: { "a.test.ts › t": { commits: 100, renders: 120000 } } },
      after: { tests: { "a.test.ts › t": { commits: 95, renders: 120010 } } },
    },
  });

  assert.deepEqual(
    report.rows.map(({ label, change, status }) => ({ label, change, status })),
    [
      { label: "外部コマンド合計", change: "1,000 -> 1,005 (+0.5%)", status: "neutral" },
      { label: "rg", change: "0 -> 5 (+5)", status: "neutral" },
      { label: "React コミット回数", change: "100 -> 95 (-5%)", status: "improved" },
      { label: "React 延べ再描画数", change: "120,000 -> 120,010 (+0%)", status: "neutral" },
    ],
  );
});

function runGit(args: string[], cwd: string): void {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Yuru Test",
    GIT_AUTHOR_EMAIL: "yuru@example.test",
    GIT_COMMITTER_NAME: "Yuru Test",
    GIT_COMMITTER_EMAIL: "yuru@example.test",
  };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  execFileSync("git", args, { cwd, stdio: "ignore", env });
}

test("CLI は HEAD とワークツリーのスナップショットを比較してテーブルのみを出力する", (t: TestContext) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-report-metrics-test-"));
  t.onTestFinished(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  runGit(["init", "-q", "-b", "main"], repoDir);
  fs.mkdirSync(path.join(repoDir, "scripts", "quality"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "test", "e2e"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "scripts", "quality", "code-metrics-snapshot.json"),
    JSON.stringify({ lines: 100, functions: 10 }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "exec-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { "git diff": 100 } } }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "render-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { commits: 100, renders: 1000 } } }),
  );
  runGit(["add", "."], repoDir);
  runGit(["commit", "-q", "-m", "initial"], repoDir);

  fs.writeFileSync(
    path.join(repoDir, "scripts", "quality", "code-metrics-snapshot.json"),
    JSON.stringify({ lines: 90, functions: 10 }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "exec-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { "git diff": 120 } } }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "render-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { commits: 95, renders: 1010 } } }),
  );

  const report = reportRepositoryMetrics(repoDir);
  assertVerticalPipesAligned(report.table);

  const stdout = execFileSync(process.execPath, [scriptPath], {
    cwd: repoDir,
    encoding: "utf8",
  });
  assert.match(stdout, /src の行数/);
  assert.match(stdout, /100 -> 90 \(-10\)/);
  assert.match(stdout, /git diff/);
  assert.match(stdout, /100 -> 120 \(\+20%\)/);
  assert.match(stdout, /1,000 -> 1,010 \(\+1%\)/);
  assert.match(stdout, /（要記入）/);
  assert.doesNotMatch(stdout, /備考の参考/);
});
