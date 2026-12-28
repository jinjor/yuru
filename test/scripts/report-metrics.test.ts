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
} from "../../scripts/report-metrics.mjs";

const scriptPath = path.resolve("scripts/report-metrics.mjs");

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
      before: { tests: { "a.test.ts › t": { "git diff": 1 } } },
      after: { tests: { "a.test.ts › t": { "git diff": 2 } } },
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

test("buildMetricsReport は min が無くても higherIsBetter な指標の増減を正しく良悪判定する", () => {
  const report = buildMetricsReport({
    codeMetrics: {
      before: { unitModularity: 0.34, featureModularity: 0.68 },
      after: { unitModularity: 0.35, featureModularity: 0.67 },
    },
    execCounts: { before: null, after: null },
    renderCounts: { before: null, after: null },
  });

  assert.deepEqual(
    report.rows.map(({ label, worsened }) => ({ label, worsened })),
    [
      {
        label: "機能・基盤単位のモジュール性（全辺、-0.5〜1、高いほど良い）",
        worsened: false,
      },
      {
        label: "機能間のモジュール性（共通基盤・入口を除く、-0.5〜1、高いほど良い）",
        worsened: true,
      },
    ],
  );
  assert.deepEqual(report.hints, []);
});

test("buildMetricsReport は悪化した指標にだけ備考プレースホルダを付け、縦線を揃える", () => {
  const report = buildMetricsReport({
    codeMetrics: {
      before: { directoryModularity: 0.3, lines: 1000, functions: 50 },
      after: { directoryModularity: 0.295, lines: 950, functions: 52 },
    },
    execCounts: {
      before: {
        tests: {
          "a.test.ts › kept": { "git diff": 10, "git status": 5 },
          "b.test.ts › removed": { "git diff": 100 },
        },
      },
      after: {
        tests: {
          "a.test.ts › kept": { "git diff": 14, "git status": 3 },
          "c.test.ts › added": { "git diff": 200 },
        },
      },
    },
    renderCounts: {
      before: {
        tests: {
          "a.test.ts › kept": { commits: 20, renders: 200 },
        },
      },
      after: {
        tests: {
          "a.test.ts › kept": { commits: 18, renders: 215 },
        },
      },
    },
  });

  assertVerticalPipesAligned(report.table);

  assert.deepEqual(
    report.rows.map(({ category, label, change, worsened }) => ({
      category,
      label,
      change,
      worsened,
    })),
    [
      {
        category: "品質",
        label: "ディレクトリのモジュール性（-0.5〜1、高いほど良い）",
        change: "0.3 -> 0.295 (-0.005)",
        worsened: true,
      },
      {
        category: "品質",
        label: "src の行数",
        change: "1,000 -> 950 (-50)",
        worsened: false,
      },
      {
        category: "品質",
        label: "関数の数",
        change: "50 -> 52 (+2)",
        worsened: true,
      },
      {
        category: "E2E実行",
        label: "外部コマンド合計",
        change: "15 -> 17 (+2)",
        worsened: true,
      },
      {
        category: "E2E実行",
        label: "git diff",
        change: "10 -> 14 (+4)",
        worsened: true,
      },
      {
        category: "E2E実行",
        label: "git status",
        change: "5 -> 3 (-2)",
        worsened: false,
      },
      {
        category: "E2E描画",
        label: "React コミット回数",
        change: "20 -> 18 (-2)",
        worsened: false,
      },
      {
        category: "E2E描画",
        label: "React 延べ再描画数",
        change: "200 -> 215 (+15)",
        worsened: true,
      },
    ],
  );

  // 悪化した行にだけ （要記入） が入り、改善した行の備考欄は空になる。
  const dataLines = report.table.split("\n").slice(2);
  for (let i = 0; i < report.rows.length; i += 1) {
    assert.equal(dataLines[i].includes("（要記入）"), report.rows[i].worsened);
  }

  // 参考情報に目安割れ・増加テスト・新規/削除テスト件数が含まれる。
  assert.ok(report.hints.some((hint) => hint.includes("目安 0.3 を下回っています")));
  assert.ok(report.hints.some((hint) => hint.includes("a.test.ts › kept (10 -> 14, +4)")));
  assert.ok(report.hints.some((hint) => hint.includes("新規 1 件・削除 1 件")));
  assert.ok(report.hints.some((hint) => hint.includes("a.test.ts › kept (200 -> 215, +15)")));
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

test("CLI は HEAD とワークツリーのスナップショットを比較してテーブルと参考情報を出力する", (t: TestContext) => {
  const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-report-metrics-test-"));
  t.onTestFinished(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  runGit(["init", "-q", "-b", "main"], repoDir);
  fs.mkdirSync(path.join(repoDir, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(repoDir, "test", "e2e"), { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "scripts", "code-metrics-snapshot.json"),
    JSON.stringify({ lines: 100, functions: 10 }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "exec-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { "git diff": 5 } } }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "render-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { commits: 10, renders: 100 } } }),
  );
  runGit(["add", "."], repoDir);
  runGit(["commit", "-q", "-m", "initial"], repoDir);

  fs.writeFileSync(
    path.join(repoDir, "scripts", "code-metrics-snapshot.json"),
    JSON.stringify({ lines: 90, functions: 10 }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "exec-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { "git diff": 8 } } }),
  );
  fs.writeFileSync(
    path.join(repoDir, "test", "e2e", "render-counts.json"),
    JSON.stringify({ tests: { "sample.test.ts › a": { commits: 9, renders: 95 } } }),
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
  assert.match(stdout, /5 -> 8 \(\+3\)/);
  assert.match(stdout, /（要記入）/);
  assert.match(stdout, /sample\.test\.ts › a \(5 -> 8, \+3\)/);
});
