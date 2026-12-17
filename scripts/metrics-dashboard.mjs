#!/usr/bin/env node

// リポジトリ誕生から HEAD までの --first-parent コミットを並列計測し、
// 1 枚の HTML ダッシュボード (.yuru/metrics/dashboard.html) を生成する。
// キャッシュは code-metrics.mjs の内容ハッシュごとに分けるため、指標定義が変われば自動で測り直す。

import crypto from "node:crypto";
import { execFileSync, fork } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { METRIC_DEFINITIONS, measure, summarize, toSnapshot } from "./code-metrics.mjs";

const THIS_FILE = fileURLToPath(import.meta.url);
const SCRIPTS_DIR = path.dirname(THIS_FILE);
const REPO_ROOT = path.dirname(SCRIPTS_DIR);

function git(args) {
  return execFileSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function zeroSummary() {
  const zeroDist = { max: 0, p90: 0, overThreshold: 0 };
  return {
    files: 0,
    lines: 0,
    functions: 0,
    cognitiveTotal: 0,
    cyclomaticTotal: 0,
    fileLines: zeroDist,
    functionLines: zeroDist,
    componentLines: zeroDist,
    functionCallbacks: zeroDist,
    componentCallbacks: zeroDist,
    cognitive: zeroDist,
    componentCognitive: zeroDist,
    cyclomatic: zeroDist,
    nesting: zeroDist,
    fanOut: zeroDist,
    classFields: zeroDist,
    areaEdges: 0,
    rendererFolderCycles: 0,
    directoryModularity: 0,
    exports: 0,
    unusedExports: 0,
    exportedFunctionsUsedInFile: 0,
    publicMethodsUsedInClass: 0,
    hooks: {
      useEffect: 0,
      useLayoutEffect: 0,
      useState: 0,
      useReducer: 0,
      useRef: 0,
      useMemo: 0,
      useCallback: 0,
    },
    looseness: { any: 0, asAssertion: 0, nonNullAssertion: 0, tsSuppression: 0 },
    reactLintDisables: 0,
    structureTodos: 0,
    stringFormats: { builds: 0, separatorParses: 0, regexParses: 0, files: 0 },
  };
}

function measureCommitIntoCache(commit, cacheDir, tempDir) {
  const outPath = path.join(cacheDir, `${commit.hash}.json`);
  if (fs.existsSync(outPath)) {
    return;
  }

  fs.rmSync(tempDir, { recursive: true, force: true });
  fs.mkdirSync(tempDir, { recursive: true });

  const treeEntries = git([
    "ls-tree",
    "--name-only",
    commit.hash,
    "src",
    "test",
    "scripts/structure-todo.json",
    "scripts/structure-baseline.json",
  ])
    .split("\n")
    .filter(Boolean);

  let summary;
  if (!treeEntries.includes("src")) {
    summary = zeroSummary();
  } else {
    const tarPath = path.join(tempDir, ".archive.tar");
    execFileSync("git", ["archive", "--output", tarPath, commit.hash, ...treeEntries], {
      cwd: REPO_ROOT,
    });
    execFileSync("tar", ["-xf", tarPath, "-C", tempDir]);
    const srcDir = path.join(tempDir, "src");
    const testDir = path.join(tempDir, "test");
    const extraRoots = fs.existsSync(testDir) ? [testDir] : [];
    const measured = measure(srcDir, extraRoots);
    summary = summarize(measured);
  }

  const record = {
    hash: commit.hash,
    short: commit.short,
    date: commit.date,
    subject: commit.subject,
    summary,
  };
  const tmpFile = `${outPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(record)}\n`);
  fs.renameSync(tmpFile, outPath);
}

if (process.argv.includes("--worker")) {
  const cacheDir = process.argv[process.argv.indexOf("--cache-dir") + 1];
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-metrics-worker-"));
  process.on("message", (message) => {
    if (message.type === "done") {
      fs.rmSync(tempDir, { recursive: true, force: true });
      process.exit(0);
    }
    if (message.type === "commit") {
      try {
        measureCommitIntoCache(message.commit, cacheDir, tempDir);
        process.send({ type: "ok", hash: message.commit.hash });
      } catch (error) {
        process.send({
          type: "error",
          hash: message.commit.hash,
          message: error instanceof Error ? error.stack || error.message : String(error),
        });
      }
    }
  });
} else {
  await runCoordinator();
}

function listFirstParentCommits() {
  const raw = git([
    "log",
    "--reverse",
    "--first-parent",
    "--format=%H%x1f%h%x1f%ad%x1f%s",
    "--date=short",
    "HEAD",
  ]);
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, short, date, subject] = line.split("\x1f");
      return { hash, short, date, subject };
    });
}

function metricsVersionHash() {
  const hash = crypto.createHash("sha256");
  // METRIC_DEFINITIONS の文言や並び替えだけで 800 件の計測キャッシュを無効化しないよう、
  // 計測ロジック部分だけをハッシュする。
  const metricsSource = fs.readFileSync(path.join(SCRIPTS_DIR, "code-metrics.mjs"), "utf8");
  const marker = "export const METRIC_DEFINITIONS";
  const markerIndex = metricsSource.indexOf(marker);
  hash.update("summary-v1:");
  hash.update(markerIndex >= 0 ? metricsSource.slice(0, markerIndex) : metricsSource);
  for (const name of ["source-files.mjs", "class-members.mjs"]) {
    hash.update(name);
    hash.update(fs.readFileSync(path.join(SCRIPTS_DIR, name)));
  }
  return hash.digest("hex").slice(0, 12);
}

async function measureMissingCommits(missing, cacheDir) {
  if (missing.length === 0) {
    return;
  }
  const workerCount = Math.min(Math.max(1, os.availableParallelism()), 8, missing.length);
  let nextIndex = 0;
  let completed = 0;
  let failedError = null;

  await new Promise((resolve, reject) => {
    let activeWorkers = workerCount;
    for (let i = 0; i < workerCount; i++) {
      const child = fork(THIS_FILE, ["--worker", "--cache-dir", cacheDir], {
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
      const assign = () => {
        if (failedError || nextIndex >= missing.length) {
          child.send({ type: "done" });
          return;
        }
        const commit = missing[nextIndex++];
        child.send({ type: "commit", commit });
      };
      child.on("message", (msg) => {
        if (msg.type === "error") {
          failedError = new Error(`Failed measuring ${msg.hash}: ${msg.message}`);
          child.send({ type: "done" });
          return;
        }
        completed++;
        if (completed % 100 === 0 || completed === missing.length) {
          console.log(`measured ${completed}/${missing.length} commits...`);
        }
        assign();
      });
      child.on("exit", (code) => {
        if (code !== 0 && !failedError) {
          failedError = new Error(`Metrics worker exited with code ${code}`);
        }
        activeWorkers--;
        if (activeWorkers === 0) {
          if (failedError) {
            reject(failedError);
          } else {
            resolve();
          }
        }
      });
      assign();
    }
  });
}

function renderDashboardHtml(records) {
  const definitions = METRIC_DEFINITIONS.map(({ key, label, intent, featured, min }) => ({
    key,
    label,
    intent,
    featured: Boolean(featured),
    min: min ?? null,
  }));
  const payload = JSON.stringify({ definitions, records }).replaceAll("<", "\\u003c");
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Yuru コード品質指標の推移</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff; --panel: #faf9f7; --fg: #1f1e1d; --muted: #6b6a68;
    --line: #e5e3df; --accent: #2563eb; --accent-fill: rgba(37, 99, 235, 0.10);
    --good: #15803d; --bad: #b91c1c; --tip-bg: #ffffff; --tip-border: #d6d3ce;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #1f1e1d; --panel: #262624; --fg: #ecebe8; --muted: #a8a6a1;
      --line: #3a3936; --accent: #60a5fa; --accent-fill: rgba(96, 165, 250, 0.14);
      --good: #4ade80; --bad: #f87171; --tip-bg: #2b2a28; --tip-border: #45433f;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 28px; background: var(--bg); color: var(--fg); font-family: system-ui, -apple-system, "Hiragino Sans", sans-serif; line-height: 1.5; }
  header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 12px; margin-bottom: 20px; }
  h1 { margin: 0; font-size: 24px; font-weight: 600; }
  .meta { color: var(--muted); font-size: 13px; }
  .controls { display: flex; gap: 6px; flex-wrap: wrap; }
  .controls button { border: 1px solid var(--line); background: var(--panel); color: var(--fg); padding: 5px 12px; border-radius: 6px; font-size: 12px; cursor: pointer; }
  .controls button.active { border-color: var(--accent); color: var(--accent); font-weight: 600; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 14px; }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 8px; padding: 12px 14px; display: grid; gap: 6px; }
  .card.featured { grid-column: 1 / -1; border-color: var(--accent); padding: 16px 18px; }
  .card.featured h2 { font-size: 16px; }
  .card.featured .values { font-size: 14px; color: var(--fg); font-weight: 600; }
  .card.featured .chart { height: 170px; }
  .badge { display: inline-block; margin-left: 8px; padding: 1px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; vertical-align: middle; }
  .badge-ok { background: rgba(21, 128, 61, 0.14); color: var(--good); }
  .badge-bad { background: rgba(185, 28, 28, 0.14); color: var(--bad); }
  .card-head { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
  .card h2 { margin: 0; font-size: 13px; font-weight: 600; }
  .values { font-size: 12px; font-variant-numeric: tabular-nums; color: var(--muted); white-space: nowrap; }
  .intent { margin: 0; font-size: 11px; color: var(--muted); }
  .chart { position: relative; height: 110px; }
  .chart svg { width: 100%; height: 100%; display: block; overflow: visible; }
  .tip { position: fixed; pointer-events: none; background: var(--tip-bg); border: 1px solid var(--tip-border); border-radius: 6px; padding: 6px 9px; font-size: 12px; box-shadow: 0 4px 16px rgba(0, 0, 0, 0.14); max-width: 320px; z-index: 10; display: none; }
  .tip-val { font-weight: 600; font-variant-numeric: tabular-nums; }
  .tip-sub { color: var(--muted); font-size: 11px; }
</style>
</head>
<body>
<header>
  <div>
    <h1>Yuru コード品質指標の推移</h1>
    <div class="meta" id="meta"></div>
  </div>
  <div class="controls" id="controls"></div>
</header>
<div class="grid" id="grid"></div>
<div class="tip" id="tip"></div>
<script>
const DATA = ${payload};
const RANGES = [
  { id: "all", label: "全期間", count: Infinity },
  { id: "300", label: "直近 300", count: 300 },
  { id: "100", label: "直近 100", count: 100 },
  { id: "30", label: "直近 30", count: 30 },
];
let activeRange = "all";
const tip = document.getElementById("tip");

function formatNum(v) {
  return Number.isInteger(v) ? v.toLocaleString("en-US") : v.toFixed(4);
}
function formatDelta(before, after) {
  const d = Number((after - before).toFixed(4));
  if (d === 0) return "±0";
  return (d > 0 ? "+" : "") + formatNum(d);
}

function render() {
  const range = RANGES.find((r) => r.id === activeRange);
  const rows = range.count === Infinity ? DATA.records : DATA.records.slice(-range.count);
  const first = rows[0];
  const last = rows[rows.length - 1];
  document.getElementById("meta").textContent =
    rows.length + " commits (" + first.date + " " + first.short + " → " + last.date + " " + last.short + ")";

  const controls = document.getElementById("controls");
  controls.innerHTML = "";
  for (const r of RANGES) {
    const btn = document.createElement("button");
    btn.textContent = r.label;
    if (r.id === activeRange) btn.className = "active";
    btn.onclick = () => { activeRange = r.id; render(); };
    controls.appendChild(btn);
  }

  const grid = document.getElementById("grid");
  grid.innerHTML = "";
  const W = 280, H = 92, PAD_T = 8, PAD_B = 14;
  const plotH = H - PAD_T - PAD_B;

  for (const def of DATA.definitions) {
    const vals = rows.map((r) => r.snapshot[def.key] ?? 0);
    const chartW = def.featured ? 960 : W;
    const chartH = def.featured ? 150 : H;
    const chartPlotH = chartH - PAD_T - PAD_B;
    const min = def.min !== null ? Math.min(...vals, def.min) : Math.min(...vals);
    const max = def.min !== null ? Math.max(...vals, def.min) : Math.max(...vals);
    const span = max - min || 1;
    const xAt = (i) => rows.length <= 1 ? chartW / 2 : (i / (rows.length - 1)) * chartW;
    const yAt = (v) => PAD_T + chartPlotH - ((v - min) / span) * chartPlotH;

    const points = vals.map((v, i) => xAt(i).toFixed(1) + "," + yAt(v).toFixed(1)).join(" ");
    const area = "0," + (PAD_T + chartPlotH) + " " + points + " " + chartW + "," + (PAD_T + chartPlotH);
    const latestVal = vals[vals.length - 1];
    const minLine = def.min !== null
      ? '<line x1="0" y1="' + yAt(def.min).toFixed(1) + '" x2="' + chartW + '" y2="' + yAt(def.min).toFixed(1) + '" stroke="var(--good)" stroke-dasharray="4,3" stroke-width="1.2" vector-effect="non-scaling-stroke"></line>'
      : "";
    const badge = def.min !== null
      ? '<span class="badge ' + (latestVal >= def.min ? "badge-ok" : "badge-bad") + '">' +
        (latestVal >= def.min ? "OK (目安 ≥ " + def.min + ")" : "目安割れ (< " + def.min + ")") + '</span>'
      : "";

    const card = document.createElement("section");
    card.className = def.featured ? "card featured" : "card";
    card.innerHTML =
      '<div class="card-head"><h2>' + def.label + badge + '</h2>' +
      '<span class="values">' + formatNum(vals[0]) + ' → ' + formatNum(latestVal) +
      ' (' + formatDelta(vals[0], latestVal) + ')</span></div>' +
      (def.intent ? '<p class="intent">' + def.intent + '</p>' : "") +
      '<div class="chart"><svg viewBox="0 0 ' + chartW + ' ' + chartH + '" preserveAspectRatio="none">' +
      '<polygon points="' + area + '" fill="var(--accent-fill)"></polygon>' +
      minLine +
      '<polyline points="' + points + '" fill="none" stroke="var(--accent)" stroke-width="' + (def.featured ? "2" : "1.6") + '" vector-effect="non-scaling-stroke"></polyline>' +
      '<line class="cross" x1="0" y1="' + PAD_T + '" x2="0" y2="' + (PAD_T + chartPlotH) + '" stroke="var(--muted)" stroke-dasharray="2,2" stroke-width="1" style="display:none" vector-effect="non-scaling-stroke"></line>' +
      '<circle class="dot" r="3.5" fill="var(--accent)" style="display:none"></circle>' +
      '</svg></div>';

    const svg = card.querySelector("svg");
    const cross = card.querySelector(".cross");
    const dot = card.querySelector(".dot");
    svg.addEventListener("mousemove", (e) => {
      const rect = svg.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const idx = Math.round(ratio * (rows.length - 1));
      const row = rows[idx];
      const v = vals[idx];
      const cx = xAt(idx);
      const cy = yAt(v);
      cross.setAttribute("x1", cx);
      cross.setAttribute("x2", cx);
      cross.style.display = "";
      dot.setAttribute("cx", cx);
      dot.setAttribute("cy", cy);
      dot.style.display = "";
      tip.innerHTML =
        '<div class="tip-val">' + def.label + ': ' + formatNum(v) + '</div>' +
        '<div class="tip-sub">' + row.date + ' · ' + row.short + '</div>' +
        '<div>' + row.subject.replaceAll("&", "&amp;").replaceAll("<", "&lt;") + '</div>';
      tip.style.display = "block";
      const left = Math.min(window.innerWidth - tip.offsetWidth - 12, e.clientX + 12);
      const top = Math.min(window.innerHeight - tip.offsetHeight - 12, e.clientY + 12);
      tip.style.left = Math.max(8, left) + "px";
      tip.style.top = Math.max(8, top) + "px";
    });
    svg.addEventListener("mouseleave", () => {
      cross.style.display = "none";
      dot.style.display = "none";
      tip.style.display = "none";
    });
    grid.appendChild(card);
  }
}

render();
</script>
</body>
</html>
`;
}

async function runCoordinator() {
  const version = metricsVersionHash();
  const outputRoot = path.join(REPO_ROOT, ".yuru", "metrics");
  const cacheDir = path.join(outputRoot, "cache", version);
  fs.mkdirSync(cacheDir, { recursive: true });

  const commits = listFirstParentCommits();
  const missing = commits.filter((c) => !fs.existsSync(path.join(cacheDir, `${c.hash}.json`)));
  if (missing.length > 0) {
    console.log(
      `Measuring ${missing.length}/${commits.length} commits (cache key: ${version})...`,
    );
    await measureMissingCommits(missing, cacheDir);
  }

  const records = commits.map((c) => {
    const cached = JSON.parse(fs.readFileSync(path.join(cacheDir, `${c.hash}.json`), "utf8"));
    return {
      hash: cached.hash,
      short: cached.short,
      date: cached.date,
      subject: cached.subject,
      snapshot: toSnapshot(cached.summary),
    };
  });
  const htmlPath = path.join(outputRoot, "dashboard.html");
  fs.writeFileSync(htmlPath, renderDashboardHtml(records));
  console.log(`wrote ${path.relative(REPO_ROOT, htmlPath)} (${records.length} commits)`);
}
