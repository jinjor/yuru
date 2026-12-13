import path from "node:path";

export interface ExecLogEntry {
  cmd: string;
  args: string[];
}

export interface ExecCountSummary {
  total: number;
  commands: Record<string, number>;
}

// テストごとの、コマンドごとの実行回数。キーは「ファイル › describe › テスト名」。
// test/e2e/exec-counts.json の中身で、比べるときの基準値になる。
export interface ExecCountSnapshot {
  tests: Record<string, Record<string, number>>;
}

// 基準値より増えたテスト。超えたコマンドの内訳として出す。
export interface ExecCountIncrease {
  test: string;
  baseline: number;
  actual: number;
}

export interface ExecCountTolerance {
  totalRelativeMargin: number;
  totalMinMargin: number;
  commandRelativeMargin: number;
  commandMinMargin: number;
}

export interface ExecCountViolation {
  target: string;
  baseline: number;
  actual: number;
  allowedMax: number;
}

export interface ExecCountCheckResult {
  ok: boolean;
  violations: ExecCountViolation[];
}

// 実プロバイダ CLI（Claude / Codex / Devin）の応答待ち時間を含む E2E ファイル。
// API 遅延の揺れがそのままポーリング回数に跳ね返るため、スナップショット集計の対象外にする。
export const REAL_PROVIDER_E2E_FILES = [
  "provider-session.test.ts",
  "session-activity.test.ts",
  "devin-activity.test.ts",
  "worktree-view-keep-alive.test.ts",
] as const;

// 3 秒・10 秒ポーリングの境界による ±数回の揺れは許容しつつ、構造的な増加（二重走査や
// 不要な git 呼び出しの混入など）を失敗として検知するための既定マージン。
export const DEFAULT_EXEC_COUNT_TOLERANCE: ExecCountTolerance = {
  totalRelativeMargin: 0.03,
  totalMinMargin: 15,
  commandRelativeMargin: 0.05,
  commandMinMargin: 5,
};

const GIT_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--exec-path",
]);

function nextNonOption(
  args: readonly string[],
  startIndex: number,
  optionsWithValue: ReadonlySet<string>,
): { value: string; nextIndex: number } | null {
  for (let i = startIndex; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--") {
      return null;
    }
    if (optionsWithValue.has(arg)) {
      i += 1;
      continue;
    }
    if (arg.startsWith("-")) {
      continue;
    }
    return { value: arg, nextIndex: i + 1 };
  }
  return null;
}

// コマンドと引数を集計しやすいラベルに丸める。パスや SHA は落とし、
// git / gh はサブコマンド（git worktree は第 2 サブコマンドまで）を残す。
export function normalizeExecCommand(cmd: string, args: readonly string[]): string {
  const base = path.basename(cmd);
  if (base === "git") {
    const sub = nextNonOption(args, 0, GIT_OPTIONS_WITH_VALUE);
    if (!sub) {
      return "git";
    }
    if (sub.value === "worktree") {
      const action = nextNonOption(args, sub.nextIndex, new Set());
      if (action) {
        return `git worktree ${action.value}`;
      }
    }
    return `git ${sub.value}`;
  }
  if (base === "gh") {
    const sub = nextNonOption(args, 0, new Set());
    return sub ? `gh ${sub.value}` : "gh";
  }
  return base;
}

export function summarizeExecLog(jsonlContents: readonly string[]): ExecCountSummary {
  const counts = new Map<string, number>();
  let total = 0;

  for (const content of jsonlContents) {
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const entry = JSON.parse(trimmed) as ExecLogEntry;
      const key = normalizeExecCommand(entry.cmd, entry.args);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      total += 1;
    }
  }

  return { total, commands: Object.fromEntries(sortByCountDesc(counts)) };
}

function sortByCountDesc(counts: Map<string, number>): [string, number][] {
  return [...counts.entries()].sort((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return a[0].localeCompare(b[0]);
  });
}

// テストごとの回数を、コマンドごとに合計する。
export function sumExecCounts(perTest: readonly Record<string, number>[]): ExecCountSummary {
  const counts = new Map<string, number>();
  let total = 0;
  for (const commands of perTest) {
    for (const [command, count] of Object.entries(commands)) {
      counts.set(command, (counts.get(command) ?? 0) + count);
      total += count;
    }
  }
  return { total, commands: Object.fromEntries(sortByCountDesc(counts)) };
}

// exec-counts.json を読む。テストごとの形でなければ (以前の合計だけの形など) 基準値なしとして扱う。
export function parseExecCountSnapshot(json: string): ExecCountSnapshot | null {
  const value: unknown = JSON.parse(json);
  if (
    typeof value !== "object" ||
    value === null ||
    !("tests" in value) ||
    typeof value.tests !== "object" ||
    value.tests === null
  ) {
    return null;
  }
  return { tests: value.tests as Record<string, Record<string, number>> };
}

export interface ExecCountComparison {
  // 基準値のあるテスト。この合計どうしを比べる。
  comparedTests: string[];
  // 基準値の無いテスト (新しいテストや名前を変えたテスト)。比べずに、次の基準値に加える。
  newTests: string[];
  actual: ExecCountSummary;
  baseline: ExecCountSummary;
}

// 今回通ったテストのうち基準値のあるものだけを、コマンドごとに合計して基準値の合計と並べる。
export function compareExecCounts(
  actualByTest: Readonly<Record<string, Record<string, number>>>,
  baseline: ExecCountSnapshot | null,
): ExecCountComparison {
  const tests = Object.keys(actualByTest).sort();
  const comparedTests = tests.filter((test) => baseline?.tests[test] !== undefined);
  const newTests = tests.filter((test) => baseline?.tests[test] === undefined);
  return {
    comparedTests,
    newTests,
    actual: sumExecCounts(comparedTests.map((test) => actualByTest[test])),
    baseline: sumExecCounts(comparedTests.map((test) => baseline!.tests[test])),
  };
}

// target (コマンド名か "total") が基準値より増えたテストを、増えた数の多い順に返す。
export function increasesByTest(
  actualByTest: Readonly<Record<string, Record<string, number>>>,
  baseline: ExecCountSnapshot,
  comparedTests: readonly string[],
  target: string,
): ExecCountIncrease[] {
  const countOf = (commands: Record<string, number>): number =>
    target === "total"
      ? Object.values(commands).reduce((sum, count) => sum + count, 0)
      : (commands[target] ?? 0);
  return comparedTests
    .map((test) => ({
      test,
      baseline: countOf(baseline.tests[test]),
      actual: countOf(actualByTest[test]),
    }))
    .filter((increase) => increase.actual > increase.baseline)
    .sort(
      (a, b) => b.actual - b.baseline - (a.actual - a.baseline) || a.test.localeCompare(b.test),
    );
}

// 次の基準値を作る。通ったテストの値で上書きし、通らなかったテストは前の値を残す。
// keepTests を渡したとき (全体を流したとき) は、そこに無いテスト (消えた・名前を変えた) を落とす。
export function updateExecCountSnapshot(
  previous: ExecCountSnapshot | null,
  actualByTest: Readonly<Record<string, Record<string, number>>>,
  keepTests: ReadonlySet<string> | null,
): ExecCountSnapshot {
  const merged = new Map(Object.entries(previous?.tests ?? {}));
  for (const [test, commands] of Object.entries(actualByTest)) {
    merged.set(test, commands);
  }
  const tests = [...merged.keys()]
    .filter((test) => keepTests === null || keepTests.has(test))
    .sort();
  return {
    tests: Object.fromEntries(
      tests.map((test) => {
        const commands = merged.get(test)!;
        const sorted = Object.keys(commands)
          .sort()
          .map((command) => [command, commands[command]]);
        return [test, Object.fromEntries(sorted)];
      }),
    ),
  };
}

function allowedMax(baseline: number, relativeMargin: number, minMargin: number): number {
  return baseline + Math.max(minMargin, Math.ceil(baseline * relativeMargin));
}

// ベースラインからの増加が許容幅を超えていないか調べる。減少は常に許容する。
export function checkExecCounts(
  actual: ExecCountSummary,
  baseline: ExecCountSummary,
  tolerance: ExecCountTolerance = DEFAULT_EXEC_COUNT_TOLERANCE,
): ExecCountCheckResult {
  const violations: ExecCountViolation[] = [];

  const totalAllowed = allowedMax(
    baseline.total,
    tolerance.totalRelativeMargin,
    tolerance.totalMinMargin,
  );
  if (actual.total > totalAllowed) {
    violations.push({
      target: "total",
      baseline: baseline.total,
      actual: actual.total,
      allowedMax: totalAllowed,
    });
  }

  const sortedCommands = Object.keys(actual.commands).sort((a, b) => {
    const diff = actual.commands[b] - actual.commands[a];
    return diff !== 0 ? diff : a.localeCompare(b);
  });

  for (const command of sortedCommands) {
    const prev = baseline.commands[command] ?? 0;
    const curr = actual.commands[command];
    const max = allowedMax(prev, tolerance.commandRelativeMargin, tolerance.commandMinMargin);
    if (curr > max) {
      violations.push({
        target: command,
        baseline: prev,
        actual: curr,
        allowedMax: max,
      });
    }
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}

function formatDelta(delta: number): string {
  if (delta > 0) {
    return `+${delta}`;
  }
  return String(delta);
}

// 超えたコマンドごとに出す、増えたテストの数。多すぎると読めないので上位だけにする。
const MAX_INCREASES_PER_VIOLATION = 5;

export function formatExecCountReport(
  actual: ExecCountSummary,
  baseline: ExecCountSummary | null,
  options: {
    heading: string;
    violations?: readonly ExecCountViolation[];
    // 超えたコマンドごとの、増えたテスト。
    increases?: ReadonlyMap<string, readonly ExecCountIncrease[]>;
    snapshotUpdated?: boolean;
  },
): string {
  const lines = [`\n${options.heading}`];
  if (!baseline) {
    lines.push(`  total: ${actual.total}`);
    for (const [command, count] of Object.entries(actual.commands)) {
      lines.push(`  ${command}: ${count}`);
    }
    return lines.join("\n");
  }

  const totalDelta = actual.total - baseline.total;
  const totalSuffix = totalDelta === 0 ? "" : ` (${formatDelta(totalDelta)})`;
  lines.push(`  total: ${baseline.total} -> ${actual.total}${totalSuffix}`);

  const allCommands = new Set([...Object.keys(actual.commands), ...Object.keys(baseline.commands)]);
  const rows = [...allCommands]
    .map((command) => {
      const prev = baseline.commands[command] ?? 0;
      const curr = actual.commands[command] ?? 0;
      return { command, prev, curr, delta: curr - prev };
    })
    .sort((a, b) => {
      if (b.curr !== a.curr) {
        return b.curr - a.curr;
      }
      return a.command.localeCompare(b.command);
    });

  for (const row of rows) {
    const suffix = row.delta === 0 ? "" : ` (${formatDelta(row.delta)})`;
    lines.push(`  ${row.command}: ${row.prev} -> ${row.curr}${suffix}`);
  }

  if (options.violations && options.violations.length > 0) {
    lines.push("\nE2E exec count snapshot exceeded allowed thresholds:");
    for (const violation of options.violations) {
      const delta = violation.actual - violation.baseline;
      lines.push(
        `  EXCEEDED ${violation.target}: ${violation.baseline} -> ${violation.actual} (${formatDelta(delta)}, allowed <= ${violation.allowedMax})`,
      );
      for (const increase of (options.increases?.get(violation.target) ?? []).slice(
        0,
        MAX_INCREASES_PER_VIOLATION,
      )) {
        lines.push(
          `    ${increase.test}: ${increase.baseline} -> ${increase.actual} (${formatDelta(increase.actual - increase.baseline)})`,
        );
      }
    }
    if (options.snapshotUpdated) {
      lines.push(
        "  test/e2e/exec-counts.json has been updated. Review the diff and commit it if the increase is expected.",
      );
    }
  }

  return lines.join("\n");
}
