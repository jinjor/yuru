export interface RenderCountEntry {
  commits: number;
  renders: number;
}

export type RenderCountMetric = keyof RenderCountEntry;

// テストごとの React コミット数とコンポーネント再描画数。キーは「ファイル › describe › テスト名」。
// test/e2e/render-counts.json の中身で、比べるときの基準値になる。
export interface RenderCountSnapshot {
  tests: Record<string, RenderCountEntry>;
}

export interface RenderCountIncrease {
  test: string;
  baseline: number;
  actual: number;
}

export interface RenderCountTolerance {
  commitsRelativeMargin: number;
  commitsMinMargin: number;
  rendersRelativeMargin: number;
  rendersMinMargin: number;
}

export interface RenderCountViolation {
  target: RenderCountMetric;
  baseline: number;
  actual: number;
  allowedMax: number;
}

export interface RenderCountCheckResult {
  ok: boolean;
  violations: RenderCountViolation[];
}

// 非同期 IPC のバッチ具合や ResizeObserver 発火差による数%の揺れは許容しつつ、
// memo 崩れや不要な再描画ループのような構造的な増加を検知するための既定マージン。
export const DEFAULT_RENDER_COUNT_TOLERANCE: RenderCountTolerance = {
  commitsRelativeMargin: 0.08,
  commitsMinMargin: 15,
  rendersRelativeMargin: 0.08,
  rendersMinMargin: 120,
};

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function parseEntry(raw: unknown): RenderCountEntry | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return null;
  }
  const commits = (raw as { commits?: unknown }).commits;
  const renders = (raw as { renders?: unknown }).renders;
  if (!isNonNegativeInteger(commits) || !isNonNegativeInteger(renders)) {
    return null;
  }
  return { commits, renders };
}

// 1 テスト分の JSONL ログを合算する。リロードや複数回の起動があっても 1 件にまとめる。
export function summarizeRenderLog(logContents: readonly string[]): RenderCountEntry {
  let commits = 0;
  let renders = 0;
  for (const content of logContents) {
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const parsed = parseEntry(JSON.parse(trimmed) as unknown);
      if (!parsed) {
        continue;
      }
      commits += parsed.commits;
      renders += parsed.renders;
    }
  }
  return { commits, renders };
}

export function sumRenderCounts(entries: readonly RenderCountEntry[]): RenderCountEntry {
  let commits = 0;
  let renders = 0;
  for (const entry of entries) {
    commits += entry.commits;
    renders += entry.renders;
  }
  return { commits, renders };
}

export function parseRenderCountSnapshot(raw: string): RenderCountSnapshot | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const testsField = (parsed as { tests?: unknown }).tests;
  if (typeof testsField !== "object" || testsField === null || Array.isArray(testsField)) {
    return null;
  }
  const tests: Record<string, RenderCountEntry> = {};
  for (const [test, rawEntry] of Object.entries(testsField as Record<string, unknown>)) {
    const entry = parseEntry(rawEntry);
    if (!entry) {
      return null;
    }
    tests[test] = entry;
  }
  return { tests };
}

export interface RenderCountComparison {
  comparedTests: string[];
  newTests: string[];
  actual: RenderCountEntry;
  baseline: RenderCountEntry;
}

// 今回通ったテストのうち、基準値にもあるものだけを集計して比較対象にする。
export function compareRenderCounts(
  actualByTest: Readonly<Record<string, RenderCountEntry>>,
  baseline: RenderCountSnapshot | null,
): RenderCountComparison {
  const comparedTests: string[] = [];
  const newTests: string[] = [];
  const actualEntries: RenderCountEntry[] = [];
  const baselineEntries: RenderCountEntry[] = [];

  for (const test of Object.keys(actualByTest).sort()) {
    const baselineEntry = baseline?.tests[test];
    if (!baselineEntry) {
      newTests.push(test);
      continue;
    }
    comparedTests.push(test);
    actualEntries.push(actualByTest[test]);
    baselineEntries.push(baselineEntry);
  }

  return {
    comparedTests,
    newTests,
    actual: sumRenderCounts(actualEntries),
    baseline: sumRenderCounts(baselineEntries),
  };
}

export function increasesByTest(
  actualByTest: Readonly<Record<string, RenderCountEntry>>,
  baseline: RenderCountSnapshot,
  comparedTests: readonly string[],
  metric: RenderCountMetric,
): RenderCountIncrease[] {
  return comparedTests
    .map((test) => ({
      test,
      baseline: baseline.tests[test][metric],
      actual: actualByTest[test][metric],
    }))
    .filter((increase) => increase.actual > increase.baseline)
    .sort(
      (a, b) => b.actual - b.baseline - (a.actual - a.baseline) || a.test.localeCompare(b.test),
    );
}

// 次の基準値を作る。通ったテストの値で上書きし、通らなかったテストは前の値を残す。
// keepTests を渡したとき (全体を流したとき) は、そこに無いテストを落とす。
export function updateRenderCountSnapshot(
  previous: RenderCountSnapshot | null,
  actualByTest: Readonly<Record<string, RenderCountEntry>>,
  keepTests: ReadonlySet<string> | null,
): RenderCountSnapshot {
  const merged = new Map(Object.entries(previous?.tests ?? {}));
  for (const [test, entry] of Object.entries(actualByTest)) {
    merged.set(test, { commits: entry.commits, renders: entry.renders });
  }
  const tests = [...merged.keys()]
    .filter((test) => keepTests === null || keepTests.has(test))
    .sort();
  return {
    tests: Object.fromEntries(
      tests.map((test) => {
        const entry = merged.get(test);
        return [test, entry ?? { commits: 0, renders: 0 }];
      }),
    ),
  };
}

function allowedMax(baseline: number, relativeMargin: number, minMargin: number): number {
  return baseline + Math.max(minMargin, Math.ceil(baseline * relativeMargin));
}

export function checkRenderCounts(
  actual: RenderCountEntry,
  baseline: RenderCountEntry,
  tolerance: RenderCountTolerance = DEFAULT_RENDER_COUNT_TOLERANCE,
): RenderCountCheckResult {
  const violations: RenderCountViolation[] = [];
  const checks: Array<{ metric: RenderCountMetric; relativeMargin: number; minMargin: number }> = [
    {
      metric: "commits",
      relativeMargin: tolerance.commitsRelativeMargin,
      minMargin: tolerance.commitsMinMargin,
    },
    {
      metric: "renders",
      relativeMargin: tolerance.rendersRelativeMargin,
      minMargin: tolerance.rendersMinMargin,
    },
  ];
  for (const { metric, relativeMargin, minMargin } of checks) {
    const max = allowedMax(baseline[metric], relativeMargin, minMargin);
    if (actual[metric] > max) {
      violations.push({
        target: metric,
        baseline: baseline[metric],
        actual: actual[metric],
        allowedMax: max,
      });
    }
  }
  return { ok: violations.length === 0, violations };
}

function formatDelta(delta: number): string {
  if (delta > 0) {
    return `+${delta}`;
  }
  return String(delta);
}

const MAX_INCREASES_PER_VIOLATION = 5;

export function formatRenderCountReport(
  actual: RenderCountEntry,
  baseline: RenderCountEntry | null,
  options: {
    heading: string;
    violations?: readonly RenderCountViolation[];
    increases?: ReadonlyMap<RenderCountMetric, readonly RenderCountIncrease[]>;
  },
): string {
  const lines = [`\n${options.heading}`];
  const metrics: RenderCountMetric[] = ["commits", "renders"];
  if (!baseline) {
    for (const metric of metrics) {
      lines.push(`  ${metric}: ${actual[metric]}`);
    }
    return lines.join("\n");
  }

  for (const metric of metrics) {
    const delta = actual[metric] - baseline[metric];
    const suffix = delta === 0 ? "" : ` (${formatDelta(delta)})`;
    lines.push(`  ${metric}: ${baseline[metric]} -> ${actual[metric]}${suffix}`);
  }

  if (options.violations && options.violations.length > 0) {
    lines.push("\nE2E render count snapshot exceeded allowed thresholds:");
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
  }

  return lines.join("\n");
}
