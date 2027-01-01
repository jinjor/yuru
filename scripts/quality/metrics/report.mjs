#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { diffSnapshots } from "./code-metrics.mjs";
import {
  allowedMax,
  DEFAULT_EXEC_COUNT_TOLERANCE,
  DEFAULT_RENDER_COUNT_TOLERANCE,
} from "./e2e-tolerance.mjs";

const CODE_METRICS_PATHS = [
  "scripts/quality/metrics/snapshot.json",
  "scripts/quality/code-metrics-snapshot.json",
  "scripts/code-metrics-snapshot.json",
];
const EXEC_COUNTS_PATH = "test/e2e/exec-counts.json";
const RENDER_COUNTS_PATH = "test/e2e/render-counts.json";

const WORSENED_NOTE_PLACEHOLDER = "（要記入）";

const WIDE_CHAR_PATTERN =
  /[\u1100-\u115F\u2E80-\u303E\u3040-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6]/;

export function displayWidth(text) {
  let width = 0;
  for (const ch of text) {
    width += WIDE_CHAR_PATTERN.test(ch) ? 2 : 1;
  }
  return width;
}

function padRight(text, targetWidth) {
  return text + " ".repeat(Math.max(0, targetWidth - displayWidth(text)));
}

function formatNumber(value) {
  return Number.isInteger(value) ? value.toLocaleString("en-US") : String(value);
}

function formatDelta(delta) {
  if (delta > 0) {
    return `+${formatNumber(delta)}`;
  }
  return formatNumber(delta);
}

function formatChange(before, after, delta) {
  if (before === null) {
    return `(新規) ${formatNumber(after)}`;
  }
  return `${formatNumber(before)} -> ${formatNumber(after)} (${formatDelta(delta)})`;
}

function formatPercentDelta(before, delta) {
  if (before === 0) {
    return formatDelta(delta);
  }
  const sign = delta > 0 ? "+" : "-";
  const percent = Math.round((Math.abs(delta) / before) * 1000) / 10;
  const formatted = percent.toLocaleString("en-US", { maximumFractionDigits: 1 });
  return `${sign}${formatted}%`;
}

function formatPercentChange(before, after, delta) {
  if (before === null) {
    return `(新規) ${formatNumber(after)}`;
  }
  return `${formatNumber(before)} -> ${formatNumber(after)} (${formatPercentDelta(before, delta)})`;
}

function classifyCountChange(before, after, relativeMargin, minMargin) {
  if (after < before) {
    return "improved";
  }
  if (after > allowedMax(before, relativeMargin, minMargin)) {
    return "worsened";
  }
  return "neutral";
}

function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJsonFromWorktree(repoRoot, relativePath) {
  const fullPath = path.join(repoRoot, relativePath);
  if (!fs.existsSync(fullPath)) {
    return null;
  }
  return JSON.parse(fs.readFileSync(fullPath, "utf8"));
}

function readJsonFromGit(repoRoot, baseRef, relativePath) {
  try {
    const raw = execFileSync("git", ["show", `${baseRef}:${relativePath}`], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return JSON.parse(raw);
  } catch (error) {
    if (error && typeof error === "object" && error.status === 128) {
      return null;
    }
    throw error;
  }
}

function collectCodeMetricsRows(beforeSnapshot, afterSnapshot) {
  if (!isObject(afterSnapshot)) {
    return [];
  }
  const diffs = diffSnapshots(beforeSnapshot, afterSnapshot);
  const rows = [];
  for (const { definition, before, after, delta } of diffs) {
    const higherIsBetter = Boolean(definition.higherIsBetter);
    const status =
      delta === null
        ? "neutral"
        : (higherIsBetter ? delta < 0 : delta > 0)
          ? "worsened"
          : "improved";
    rows.push({
      category: "品質",
      label: definition.label,
      change: formatChange(before, after, delta),
      status,
    });
  }
  return rows;
}

function sumExecTestCommands(testsMap, testNames) {
  const commands = new Map();
  let total = 0;
  for (const name of testNames) {
    const entry = testsMap[name];
    if (!isObject(entry)) {
      continue;
    }
    for (const [command, count] of Object.entries(entry)) {
      if (typeof count !== "number") {
        continue;
      }
      commands.set(command, (commands.get(command) ?? 0) + count);
      total += count;
    }
  }
  return { total, commands };
}

function collectExecCountRows(beforeSnapshot, afterSnapshot, tolerance) {
  if (!isObject(beforeSnapshot?.tests) || !isObject(afterSnapshot?.tests)) {
    return [];
  }
  const beforeTests = beforeSnapshot.tests;
  const afterTests = afterSnapshot.tests;
  const beforeNames = new Set(Object.keys(beforeTests));
  const afterNames = new Set(Object.keys(afterTests));
  const commonTests = [...afterNames].filter((name) => beforeNames.has(name)).sort();

  const beforeSum = sumExecTestCommands(beforeTests, commonTests);
  const afterSum = sumExecTestCommands(afterTests, commonTests);

  const rows = [];
  const totalDelta = afterSum.total - beforeSum.total;
  if (totalDelta !== 0) {
    rows.push({
      category: "E2E実行",
      label: "外部コマンド合計",
      change: formatPercentChange(beforeSum.total, afterSum.total, totalDelta),
      status: classifyCountChange(
        beforeSum.total,
        afterSum.total,
        tolerance.totalRelativeMargin,
        tolerance.totalMinMargin,
      ),
    });
  }

  const allCommands = new Set([...beforeSum.commands.keys(), ...afterSum.commands.keys()]);
  const commandDiffs = [...allCommands]
    .map((command) => {
      const before = beforeSum.commands.get(command) ?? 0;
      const after = afterSum.commands.get(command) ?? 0;
      return { command, before, after, delta: after - before };
    })
    .filter((entry) => entry.delta !== 0)
    .sort((a, b) => b.delta - a.delta || a.command.localeCompare(b.command));

  for (const { command, before, after, delta } of commandDiffs) {
    rows.push({
      category: "E2E実行",
      label: command,
      change: formatPercentChange(before, after, delta),
      status: classifyCountChange(
        before,
        after,
        tolerance.commandRelativeMargin,
        tolerance.commandMinMargin,
      ),
    });
  }

  return rows;
}

function sumRenderEntries(testsMap, testNames) {
  let commits = 0;
  let renders = 0;
  for (const name of testNames) {
    const entry = testsMap[name];
    if (!isObject(entry)) {
      continue;
    }
    if (typeof entry.commits === "number") {
      commits += entry.commits;
    }
    if (typeof entry.renders === "number") {
      renders += entry.renders;
    }
  }
  return { commits, renders };
}

function collectRenderCountRows(beforeSnapshot, afterSnapshot, tolerance) {
  if (!isObject(beforeSnapshot?.tests) || !isObject(afterSnapshot?.tests)) {
    return [];
  }
  const beforeTests = beforeSnapshot.tests;
  const afterTests = afterSnapshot.tests;
  const beforeNames = new Set(Object.keys(beforeTests));
  const afterNames = new Set(Object.keys(afterTests));
  const commonTests = [...afterNames].filter((name) => beforeNames.has(name)).sort();

  const beforeSum = sumRenderEntries(beforeTests, commonTests);
  const afterSum = sumRenderEntries(afterTests, commonTests);

  const metrics = [
    {
      field: "commits",
      label: "React コミット回数",
      relativeMargin: tolerance.commitsRelativeMargin,
      minMargin: tolerance.commitsMinMargin,
    },
    {
      field: "renders",
      label: "React 延べ再描画数",
      relativeMargin: tolerance.rendersRelativeMargin,
      minMargin: tolerance.rendersMinMargin,
    },
  ];
  const rows = [];
  for (const { field, label, relativeMargin, minMargin } of metrics) {
    const delta = afterSum[field] - beforeSum[field];
    if (delta === 0) {
      continue;
    }
    rows.push({
      category: "E2E描画",
      label,
      change: formatPercentChange(beforeSum[field], afterSum[field], delta),
      status: classifyCountChange(beforeSum[field], afterSum[field], relativeMargin, minMargin),
    });
  }
  return rows;
}

export function formatMetricsReportTable(rows) {
  if (rows.length === 0) {
    return "指標に変化はありません。";
  }
  const header = ["区分", "指標", "変化", "備考"];
  const cells = rows.map((row) => [row.category, row.label, row.change, row.note]);
  const allRows = [header, ...cells];
  const widths = [0, 1, 2].map((col) => Math.max(...allRows.map((row) => displayWidth(row[col]))));
  const noteWidth = Math.max(displayWidth(header[3]), ...cells.map((row) => displayWidth(row[3])));

  const lines = [];
  lines.push(
    `| ${padRight(header[0], widths[0])} | ${padRight(header[1], widths[1])} | ${padRight(header[2], widths[2])} | ${padRight(header[3], noteWidth)} |`,
  );
  lines.push(
    `| ${"-".repeat(widths[0])} | ${"-".repeat(widths[1])} | ${"-".repeat(widths[2])} | ${"-".repeat(noteWidth)} |`,
  );
  for (const row of cells) {
    const noteCell = row[3] ? ` ${padRight(row[3], noteWidth)} ` : ` ${" ".repeat(noteWidth)} `;
    lines.push(
      `| ${padRight(row[0], widths[0])} | ${padRight(row[1], widths[1])} | ${padRight(row[2], widths[2])} |${noteCell}|`,
    );
  }
  return lines.join("\n");
}

function findNote(row, notes) {
  return (
    notes[`${row.category} / ${row.label}`] ??
    notes[row.label] ??
    (row.status === "worsened" ? WORSENED_NOTE_PLACEHOLDER : "")
  );
}

export function buildMetricsReport({
  codeMetrics,
  execCounts,
  renderCounts,
  notes = {},
  execTolerance = DEFAULT_EXEC_COUNT_TOLERANCE,
  renderTolerance = DEFAULT_RENDER_COUNT_TOLERANCE,
}) {
  const codeRows = collectCodeMetricsRows(codeMetrics?.before ?? null, codeMetrics?.after ?? null);
  const execRows = collectExecCountRows(
    execCounts?.before ?? null,
    execCounts?.after ?? null,
    execTolerance,
  );
  const renderRows = collectRenderCountRows(
    renderCounts?.before ?? null,
    renderCounts?.after ?? null,
    renderTolerance,
  );
  const rows = [...codeRows, ...execRows, ...renderRows].map((row) => ({
    ...row,
    note: findNote(row, notes),
  }));
  return {
    rows,
    table: formatMetricsReportTable(rows),
  };
}

export function reportRepositoryMetrics(
  repoRoot,
  baseRef = "HEAD",
  { headRef = null, notes = {} } = {},
) {
  const readsWorkingTree = headRef === null;
  const readFirst = (reader, relativePaths) => {
    for (const relativePath of relativePaths) {
      const value = reader(relativePath);
      if (value !== null) {
        return value;
      }
    }
    return null;
  };
  const readBoth = (relativePaths) => {
    const paths = Array.isArray(relativePaths) ? relativePaths : [relativePaths];
    return {
      before: readFirst((relativePath) => readJsonFromGit(repoRoot, baseRef, relativePath), paths),
      after: readsWorkingTree
        ? readFirst((relativePath) => readJsonFromWorktree(repoRoot, relativePath), paths)
        : readFirst((relativePath) => readJsonFromGit(repoRoot, headRef, relativePath), paths),
    };
  };
  return buildMetricsReport({
    codeMetrics: readBoth(CODE_METRICS_PATHS),
    execCounts: readBoth(EXEC_COUNTS_PATH),
    renderCounts: readBoth(RENDER_COUNTS_PATH),
    notes,
  });
}

function parseCliArgs(args) {
  let baseRef = "HEAD";
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--base" && args[i + 1]) {
      baseRef = args[++i];
    }
  }
  return { baseRef };
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedUrl === import.meta.url) {
  const { baseRef } = parseCliArgs(process.argv.slice(2));
  const report = reportRepositoryMetrics(process.cwd(), baseRef);
  console.log(report.table);
}
