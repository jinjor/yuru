export function renderReportHtml(data) {
  const payload = JSON.stringify({
    ...data,
    metricsReport: { rows: data.metricsReport.rows },
  }).replaceAll("<", "\\u003c");
  return `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Changes Report — ${escapeHtml(data.meta.branch)}</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #ffffff;
    --panel: #faf9f7;
    --panel-2: #f3f1ed;
    --fg: #1f1e1d;
    --muted: #6b6a68;
    --line: #e5e3df;
    --line-strong: #cfccc6;
    --accent: #2563eb;
    --good: #15803d;
    --warn: #b45309;
    --bad: #b91c1c;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #1c1b1a;
      --panel: #252422;
      --panel-2: #2e2d2a;
      --fg: #ecebe8;
      --muted: #a6a39d;
      --line: #3a3835;
      --line-strong: #524f4a;
      --accent: #60a5fa;
      --good: #4ade80;
      --warn: #fbbf24;
      --bad: #f87171;
    }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--fg);
    font-family: system-ui, -apple-system, "Hiragino Sans", "Noto Sans JP", sans-serif;
    font-size: 13px;
    line-height: 1.5;
  }
  button { font: inherit; color: inherit; cursor: pointer; }

  .topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    background: var(--bg);
    border-bottom: 1px solid var(--line);
    padding: 12px 24px 0;
  }
  .topbar-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 10px;
  }
  .title-block { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
  .title-block h1 { margin: 0; font-size: 16px; font-weight: 650; }
  .branch-meta { font-family: var(--mono); font-size: 11.5px; color: var(--muted); }

  .tabs { display: flex; gap: 4px; overflow-x: auto; }
  .tab {
    border: none;
    background: transparent;
    padding: 8px 14px;
    font-size: 12.5px;
    font-weight: 500;
    color: var(--muted);
    border-bottom: 2px solid transparent;
    white-space: nowrap;
  }
  .tab:hover { color: var(--fg); }
  .tab.active { color: var(--fg); border-bottom-color: var(--fg); font-weight: 600; }

  .main {
    padding: 20px 24px 64px;
    max-width: 1360px;
    margin: 0 auto;
  }

  .toolbar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }
  .check-chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    border: 1px solid var(--line);
    background: var(--panel);
    border-radius: 6px;
    padding: 4px 10px;
    font-size: 12px;
    cursor: pointer;
    user-select: none;
  }
  .legend {
    display: flex;
    flex-wrap: wrap;
    gap: 14px;
    font-size: 11.5px;
    color: var(--muted);
    align-items: center;
  }
  .legend-item { display: inline-flex; align-items: center; gap: 5px; }
  .swatch { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
  .line-swatch { width: 18px; height: 2px; display: inline-block; }
  .empty { color: var(--muted); font-size: 12px; padding: 24px; text-align: center; }
  svg.diagram { display: block; }

  .metrics-wrap {
    border: 1px solid var(--line);
    border-radius: 8px;
    overflow-x: auto;
    background: var(--bg);
  }
  .metrics-table {
    width: 100%;
    border-collapse: collapse;
    font-size: 12.5px;
  }
  .metrics-table th, .metrics-table td {
    text-align: left;
    padding: 7px 12px;
    border-bottom: 1px solid var(--line);
    vertical-align: top;
  }
  .metrics-table tr:last-child td { border-bottom: none; }
  .metrics-table th {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--muted);
    background: var(--panel);
  }
  .metrics-table td.cat { white-space: nowrap; color: var(--muted); }
  .metrics-table td.change {
    font-family: var(--mono);
    font-size: 12px;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .metrics-table td.change.worsened { color: var(--bad); }
  .metrics-table td.change.improved { color: var(--good); }
  .metrics-table td.note { color: var(--muted); }
  .metrics-table td.note.pending { color: var(--bad); }

  .link-board {
    position: relative;
    display: grid;
    grid-template-columns: minmax(300px, 400px) minmax(120px, 1fr) minmax(320px, 480px);
    align-items: start;
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 20px 24px 24px;
    min-height: 240px;
  }
  .link-col { display: flex; flex-direction: column; position: relative; z-index: 2; }
  .link-col.ipc-col { gap: 8px; }
  .tree-row-wrap { display: flex; align-items: center; height: 52px; }
  .tree-gutter { display: block; flex-shrink: 0; height: 52px; overflow: visible; }
  .tree-row-wrap .link-row { flex: 1; min-width: 0; }
  .link-row {
    position: relative;
    display: flex;
    flex-direction: column;
    justify-content: center;
    gap: 1px;
    height: 46px;
    padding: 0 12px;
    border-radius: 7px;
    border: 1px solid var(--line);
    background: var(--panel);
    transition: opacity 0.15s, border-color 0.15s;
  }
  .ipc-col .link-row { height: auto; min-height: 46px; padding: 7px 12px; }
  .link-row.hot { border-color: var(--accent); }
  .link-row.dim { opacity: 0.22; }
  .link-row.st-added { border-left: 3px solid var(--good); }
  .link-row.st-modified { border-left: 3px solid var(--warn); }
  .link-row.st-removed { border-left: 3px solid var(--bad); }
  .link-row.st-existing { background: var(--bg); }
  .link-row.is-parent-only { background: transparent; border-style: dashed; border-color: var(--line); }
  .link-row.is-parent-only.st-added { border-left: 3px solid var(--good); }
  .link-row.is-parent-only.st-modified { border-left: 3px solid var(--warn); }
  .link-row-name {
    font-family: var(--mono);
    font-size: 12px;
    font-weight: 550;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .link-row.st-existing .link-row-name { color: var(--muted); font-weight: 450; }
  .link-row-path, .link-row-sig {
    font-family: var(--mono);
    font-size: 10.5px;
    color: var(--muted);
    line-height: 1.4;
  }
  .link-row-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .link-row-sig { word-break: break-word; }
  .ipc-row-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .ipc-kind-tag {
    font-family: var(--mono);
    font-size: 10px;
    font-weight: 550;
    padding: 0 6px;
    border-radius: 4px;
    flex-shrink: 0;
    background: var(--panel-2);
    color: var(--muted);
  }
  .link-svg-layer {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    pointer-events: none;
    z-index: 1;
    overflow: visible;
  }
  .link-wire { fill: none; transition: opacity 0.15s, stroke-width 0.15s; }
  .link-wire.dim { opacity: 0.08; }
  .link-wire.hot { stroke-width: 2.3; opacity: 1; }
  .link-wire-label { font-family: var(--mono); font-size: 10.5px; opacity: 0; transition: opacity 0.15s; }
  .link-wire-label.hot { opacity: 1; }

  .svc-board {
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 18px 20px;
    overflow-x: auto;
  }
  .svc-node { transition: opacity 0.15s; }
  .svc-node.dim { opacity: 0.18; }
  .svc-edge { transition: opacity 0.15s, stroke-width 0.15s; }
  .svc-edge.dim { opacity: 0.04; }
  .svc-edge.hot { opacity: 1; stroke-width: 2.2; }

  .seq-list { display: flex; flex-direction: column; gap: 14px; }
  .seq-card {
    background: var(--bg);
    border: 1px solid var(--line);
    border-radius: 10px;
    overflow: hidden;
  }
  .seq-card.st-added { border-left: 3px solid var(--good); }
  .seq-card.st-modified { border-left: 3px solid var(--warn); }
  .seq-card.st-removed { border-left: 3px solid var(--bad); }
  .seq-card-head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 16px;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
  }
  .seq-card-title { display: flex; align-items: center; gap: 8px; }
  .seq-card-body { padding: 14px 16px 16px; overflow-x: auto; }
  .seq-summary { font-size: 12px; color: var(--muted); margin: 0 0 12px; }
  .seq-hybrid {
    display: grid;
    grid-template-columns: auto minmax(280px, 1fr);
    gap: 0 20px;
    align-items: start;
  }
  .seq-notes { padding-top: 48px; }
  .seq-note-row {
    height: 46px;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 8px;
    border-radius: 5px;
    transition: background 0.12s;
  }
  .seq-note-row.hot { background: color-mix(in srgb, var(--accent) 7%, transparent); }
  .seq-note-cond { font-size: 10.5px; color: var(--fg); font-weight: 600; line-height: 1.3; }
  .seq-note-text { font-size: 11.5px; color: var(--muted); line-height: 1.35; }
  .seq-step-row.hot line { stroke-width: 2.2; stroke: var(--accent); }
</style>
</head>
<body>
<div class="topbar">
  <div class="topbar-head">
    <div class="title-block">
      <h1>Changes Report</h1>
      <span class="branch-meta" id="branch-meta"></span>
    </div>
  </div>
  <nav class="tabs" id="tabs"></nav>
</div>
<main class="main" id="main"></main>

<script>
const DATA = ${payload};

const TABS = [
  { id: "metrics", label: "指標" },
  { id: "comp-ipc", label: "コンポーネント ↔ IPC" },
  { id: "service-deps", label: "サービス依存" },
  { id: "ipc-seq", label: "IPC シーケンス" },
];

const state = {
  tab: "metrics",
  showParentComps: false,
  svcShowAll: false,
  seqShowInfra: false,
};

function esc(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function initHeader() {
  const m = DATA.meta;
  document.getElementById("branch-meta").textContent = m.branch + "  (" + m.baseHash + " → " + m.headHash + ")";
}

function renderTabs() {
  const el = document.getElementById("tabs");
  el.innerHTML = TABS.map((t) => \`<button class="tab \${state.tab === t.id ? "active" : ""}" data-tab="\${t.id}">\${esc(t.label)}</button>\`).join("");
  el.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tab = btn.dataset.tab;
      renderTabs();
      renderMain();
    });
  });
}

function renderMetrics() {
  const { rows } = DATA.metricsReport;
  if (!rows.length) {
    return '<div class="metrics-wrap"><div class="empty">指標に変化はありません。</div></div>';
  }
  return \`
    <div class="metrics-wrap">
      <table class="metrics-table">
        <thead>
          <tr>
            <th>区分</th>
            <th>指標</th>
            <th>変化</th>
            <th>備考</th>
          </tr>
        </thead>
        <tbody>
          \${rows.map((r) => {
            const changeCls = r.status === "worsened" ? "worsened" : r.status === "improved" ? "improved" : "";
            const isPending = r.note === "（要記入）";
            return \`
              <tr>
                <td class="cat">\${esc(r.category)}</td>
                <td>\${esc(r.label)}</td>
                <td class="change \${changeCls}">\${esc(r.change)}</td>
                <td class="note\${isPending ? " pending" : ""}">\${esc(r.note)}</td>
              </tr>
            \`;
          }).join("")}
        </tbody>
      </table>
    </div>
  \`;
}

function renderCompIpc() {
  const byKey = new Map(DATA.components.map((c) => [c.key, c]));
  const changedComps = DATA.components.filter((c) => c.status !== "existing");
  const changedSet = new Set(changedComps.map((c) => c.key));

  const candidateEdges = DATA.compIpc.edges.filter((e) => {
    if (!changedSet.has(e.componentKey)) {return false;}
    const ipc = DATA.compIpc.ipcs.find((x) => x.channel === e.channel);
    return e.status !== "existing" || (ipc && ipc.status !== "existing");
  });
  const connectedCompKeys = new Set(candidateEdges.map((e) => e.componentKey));

  const seen = new Set();
  const buildTreeNode = (key) => {
    if (seen.has(key)) {return null;}
    const c = byKey.get(key);
    if (!c || !changedSet.has(key)) {return null;}
    seen.add(key);
    const children = [];
    for (const childKey of c.visibleChildren) {
      if (changedSet.has(childKey)) {
        const childNode = buildTreeNode(childKey);
        if (childNode) {children.push(childNode);}
      }
    }
    return { comp: c, children };
  };

  const roots = changedComps.filter((c) => !c.parents.some((p) => changedSet.has(p)));
  const forest = [];
  for (const r of roots) { const n = buildTreeNode(r.key); if (n) {forest.push(n);} }
  for (const c of changedComps) { const n = buildTreeNode(c.key); if (n) {forest.push(n);} }

  const pruneToIpc = (node) => {
    const keptChildren = node.children.map(pruneToIpc).filter(Boolean);
    if (!connectedCompKeys.has(node.comp.key) && keptChildren.length === 0) {return null;}
    return { comp: node.comp, children: keptChildren };
  };
  const prunedForest = forest.map(pruneToIpc).filter(Boolean);

  const orderedComps = [];
  const flatten = (node, depth, ancestorsContinue, isLast, isFirstChild) => {
    orderedComps.push({ comp: node.comp, depth, ancestorsContinue, isLast, isFirstChild });
    node.children.forEach((child, idx) => {
      const childIsLast = idx === node.children.length - 1;
      const nextAncestors = depth === 0 ? [] : [...ancestorsContinue, !isLast];
      flatten(child, depth + 1, nextAncestors, childIsLast, idx === 0);
    });
  };
  prunedForest.forEach((root, idx) => flatten(root, 0, [], idx === prunedForest.length - 1, false));

  const visibleCompRows = orderedComps.filter(({ comp }) => state.showParentComps || connectedCompKeys.has(comp.key));
  const visibleCompSet = new Set(visibleCompRows.map((r) => r.comp.key));
  const visibleEdges = candidateEdges.filter((e) => visibleCompSet.has(e.componentKey));

  const usedChannels = new Set(visibleEdges.map((e) => e.channel));
  const visibleIpcs = DATA.compIpc.ipcs.filter((ipc) => ipc.status !== "existing" || usedChannels.has(ipc.channel));

  const compIndex = new Map(visibleCompRows.map((r, i) => [r.comp.key, i]));
  const avgY = (channel) => {
    const ys = visibleEdges.filter((e) => e.channel === channel && compIndex.has(e.componentKey)).map((e) => compIndex.get(e.componentKey));
    return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 9999;
  };
  visibleIpcs.sort((a, b) => avgY(a.channel) - avgY(b.channel) || a.channel.localeCompare(b.channel));

  const renderTreeGutter = (depth, ancestorsContinue, isLast, isFirstChild) => {
    if (!state.showParentComps || depth === 0) {return "";}
    const step = 20, w = depth * step, h = 52, midY = 26, r = 6, topY = isFirstChild ? -3 : 0;
    const lines = [];
    for (let d = 0; d < depth - 1; d++) {
      if (ancestorsContinue[d]) {
        const x = d * step + 10;
        lines.push(\`<line x1="\${x}" y1="0" x2="\${x}" y2="\${h}" stroke="var(--line-strong)" stroke-width="1.3" />\`);
      }
    }
    const x = (depth - 1) * step + 10;
    if (isLast) {
      lines.push(\`<path d="M \${x} \${topY} V \${midY - r} Q \${x} \${midY} \${x + r} \${midY} H \${w}" fill="none" stroke="var(--line-strong)" stroke-width="1.3" />\`);
    } else {
      lines.push(\`<line x1="\${x}" y1="\${topY}" x2="\${x}" y2="\${h}" stroke="var(--line-strong)" stroke-width="1.3" />\`);
      lines.push(\`<path d="M \${x} \${midY - r} Q \${x} \${midY} \${x + r} \${midY} H \${w}" fill="none" stroke="var(--line-strong)" stroke-width="1.3" />\`);
    }
    return \`<svg class="tree-gutter" width="\${w}" height="\${h}" viewBox="0 0 \${w} \${h}">\${lines.join("")}</svg>\`;
  };

  const compRowsHtml = visibleCompRows.map(({ comp, depth, ancestorsContinue, isLast, isFirstChild }) => {
    const isParentOnly = !visibleEdges.some((e) => e.componentKey === comp.key);
    return \`
      <div class="tree-row-wrap">
        \${renderTreeGutter(depth, ancestorsContinue, isLast, isFirstChild)}
        <div class="link-row st-\${comp.status}\${isParentOnly ? " is-parent-only" : ""}" data-comp-key="\${esc(comp.key)}">
          <span class="link-row-name"><span style="color:var(--muted)">&lt;</span>\${esc(comp.name)}<span style="color:var(--muted)">&gt;</span></span>
          <span class="link-row-path" title="\${esc(comp.file)}">\${esc(comp.file)}</span>
        </div>
      </div>
    \`;
  }).join("");

  const kindLabel = (k) => (k === "channel" ? "live" : k);
  const ipcRowsHtml = visibleIpcs.map((ipc) => \`
    <div class="link-row st-\${ipc.status}" data-ipc-ch="\${esc(ipc.channel)}">
      <div class="ipc-row-head">
        <span class="link-row-name">\${esc(ipc.channel)}</span>
        <span class="ipc-kind-tag">\${esc(kindLabel(ipc.kind))}</span>
      </div>
      \${ipc.signature ? \`<span class="link-row-sig">\${esc(ipc.signature)}</span>\` : ""}
    </div>
  \`).join("");

  return \`
    <div class="toolbar">
      <label class="check-chip">
        <input type="checkbox" id="toggle-parent-comps" \${state.showParentComps ? "checked" : ""}>
        <span>親コンポーネントを表示</span>
      </label>
      <div class="legend">
        <span class="legend-item"><span class="swatch" style="background:var(--good)"></span>新規</span>
        <span class="legend-item"><span class="swatch" style="background:var(--warn)"></span>変更</span>
        <span class="legend-item"><span class="swatch" style="background:var(--bad)"></span>削除</span>
        <span class="legend-item"><span class="swatch" style="background:var(--line-strong)"></span>既存</span>
        <span class="legend-item"><span class="line-swatch" style="background:var(--good)"></span>呼出追加</span>
        <span class="legend-item"><span class="line-swatch" style="border-top:2px dashed var(--bad)"></span>呼出削除</span>
      </div>
    </div>
    <div class="link-board" id="comp-ipc-board" data-edges="\${esc(JSON.stringify(visibleEdges))}">
      <div class="link-col">\${compRowsHtml || '<div class="empty">該当なし</div>'}</div>
      <div></div>
      <div class="link-col ipc-col">\${ipcRowsHtml || '<div class="empty">該当なし</div>'}</div>
      <svg class="link-svg-layer" id="comp-ipc-svg"></svg>
    </div>
  \`;
}

function wireCompIpcBoard(container) {
  const board = container.querySelector("#comp-ipc-board");
  if (!board) {return;}
  const svg = board.querySelector("#comp-ipc-svg");
  const edges = JSON.parse(board.dataset.edges || "[]");

  const draw = () => {
    const bRect = board.getBoundingClientRect();
    const compEls = new Map();
    board.querySelectorAll("[data-comp-key]").forEach((el) => compEls.set(el.dataset.compKey, el));
    const ipcEls = new Map();
    board.querySelectorAll("[data-ipc-ch]").forEach((el) => ipcEls.set(el.dataset.ipcCh, el));

    const parts = [\`<defs>
      <marker id="ci-arr-added" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--good)"/></marker>
      <marker id="ci-arr-removed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--bad)"/></marker>
      <marker id="ci-arr-exist" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--line-strong)"/></marker>
      <marker id="ci-arr-hot" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)"/></marker>
    </defs>\`];

    edges.forEach((e, idx) => {
      const cEl = compEls.get(e.componentKey);
      const iEl = ipcEls.get(e.channel);
      if (!cEl || !iEl) {return;}
      const cr = cEl.getBoundingClientRect();
      const ir = iEl.getBoundingClientRect();
      const x1 = cr.right - bRect.left;
      const y1 = cr.top + cr.height / 2 - bRect.top;
      const x2 = ir.left - bRect.left;
      const y2 = ir.top + ir.height / 2 - bRect.top;
      const dx = Math.max(40, (x2 - x1) * 0.48);
      const d = \`M \${x1} \${y1} C \${x1 + dx} \${y1}, \${x2 - dx} \${y2}, \${x2 - 4} \${y2}\`;
      const isAdded = e.status === "added";
      const isRemoved = e.status === "removed";
      const stroke = isAdded ? "var(--good)" : isRemoved ? "var(--bad)" : "var(--line-strong)";
      const marker = isAdded ? "url(#ci-arr-added)" : isRemoved ? "url(#ci-arr-removed)" : "url(#ci-arr-exist)";
      const dash = isRemoved ? 'stroke-dasharray="5 3"' : "";
      const sw = isAdded || isRemoved ? 1.8 : 1.2;
      const op = isAdded ? 0.88 : isRemoved ? 0.8 : 0.65;
      const trig = e.triggers?.join(", ") || "";
      parts.push(\`<path class="link-wire" data-idx="\${idx}" data-comp="\${esc(e.componentKey)}" data-ipc="\${esc(e.channel)}" data-orig-stroke="\${stroke}" data-orig-marker="\${marker}" d="\${d}" stroke="\${stroke}" stroke-width="\${sw}" \${dash} opacity="\${op}" marker-end="\${marker}" />\`);
      if (trig) {
        parts.push(\`<text class="link-wire-label" data-idx="\${idx}" x="\${(x1 + x2) / 2}" y="\${(y1 + y2) / 2 - 6}" text-anchor="middle" fill="var(--accent)">\${esc(trig)}</text>\`);
      }
    });
    svg.setAttribute("viewBox", \`0 0 \${bRect.width} \${bRect.height}\`);
    svg.innerHTML = parts.join("");
  };

  requestAnimationFrame(draw);
  if (window._ciResizeObs) {window._ciResizeObs.disconnect();}
  window._ciResizeObs = new ResizeObserver(draw);
  window._ciResizeObs.observe(board);

  const highlight = (matchFn) => {
    const hotComps = new Set(), hotIpcs = new Set(), hotIdxs = new Set();
    board.querySelectorAll(".link-wire").forEach((w) => {
      const hit = matchFn(w.dataset.comp, w.dataset.ipc);
      w.classList.toggle("hot", hit);
      w.classList.toggle("dim", !hit);
      if (hit) {
        hotComps.add(w.dataset.comp); hotIpcs.add(w.dataset.ipc); hotIdxs.add(w.dataset.idx);
        w.setAttribute("stroke", "var(--accent)"); w.setAttribute("marker-end", "url(#ci-arr-hot)");
      } else {
        w.setAttribute("stroke", w.dataset.origStroke); w.setAttribute("marker-end", w.dataset.origMarker);
      }
    });
    board.querySelectorAll(".link-wire-label").forEach((l) => l.classList.toggle("hot", hotIdxs.has(l.dataset.idx)));
    board.querySelectorAll("[data-comp-key]").forEach((el) => {
      const hit = matchFn(el.dataset.compKey, null) || hotComps.has(el.dataset.compKey);
      el.classList.toggle("hot", hit); el.classList.toggle("dim", !hit);
    });
    board.querySelectorAll("[data-ipc-ch]").forEach((el) => {
      const hit = matchFn(null, el.dataset.ipcCh) || hotIpcs.has(el.dataset.ipcCh);
      el.classList.toggle("hot", hit); el.classList.toggle("dim", !hit);
    });
  };
  const clearHighlight = () => {
    board.querySelectorAll(".link-wire").forEach((w) => {
      w.classList.remove("hot", "dim");
      w.setAttribute("stroke", w.dataset.origStroke); w.setAttribute("marker-end", w.dataset.origMarker);
    });
    board.querySelectorAll(".link-wire-label").forEach((l) => l.classList.remove("hot"));
    board.querySelectorAll(".link-row").forEach((el) => el.classList.remove("hot", "dim"));
  };

  board.querySelectorAll("[data-comp-key]").forEach((el) => {
    el.addEventListener("mouseenter", () => highlight((c) => c === el.dataset.compKey));
    el.addEventListener("mouseleave", clearHighlight);
  });
  board.querySelectorAll("[data-ipc-ch]").forEach((el) => {
    el.addEventListener("mouseenter", () => highlight((_, i) => i === el.dataset.ipcCh));
    el.addEventListener("mouseleave", clearHighlight);
  });
}

function renderServiceDeps() {
  const allNodes = DATA.serviceGraph.nodes;
  const allEdges = DATA.serviceGraph.edges;
  let nodes = allNodes;
  let edges = allEdges;

  if (!state.svcShowAll) {
    const active = new Set(allNodes.filter((n) => n.status !== "existing").map((n) => n.id));
    for (const e of allEdges) {
      if (e.status !== "existing" || active.has(e.from)) {
        active.add(e.from);
        active.add(e.to);
      }
    }
    nodes = allNodes.filter((n) => active.has(n.id));
    const nodeSet = new Set(nodes.map((n) => n.id));
    edges = allEdges.filter((e) => nodeSet.has(e.from) && nodeSet.has(e.to));
  }

  return \`
    <div class="toolbar">
      <label class="check-chip">
        <input type="checkbox" id="toggle-svc-all" \${state.svcShowAll ? "checked" : ""}>
        <span>すべてのサービスを表示</span>
      </label>
      <div class="legend">
        <span class="legend-item"><span class="swatch" style="background:var(--good)"></span>新規</span>
        <span class="legend-item"><span class="swatch" style="background:var(--warn)"></span>変更</span>
        <span class="legend-item"><span class="swatch" style="background:var(--bad)"></span>削除</span>
        <span class="legend-item"><span class="line-swatch" style="background:var(--good)"></span>依存追加</span>
        <span class="legend-item"><span class="line-swatch" style="border-top:2px dashed var(--bad)"></span>依存削除</span>
      </div>
    </div>
    <div class="svc-board" id="svc-board">\${buildServiceDagSvg(nodes, edges)}</div>
  \`;
}

function buildServiceDagSvg(nodes, edges) {
  if (!nodes.length) {return '<div class="empty">該当サービスなし</div>';}

  const heightMap = new Map(nodes.map((n) => [n.id, 0]));
  for (let pass = 0; pass < nodes.length; pass++) {
    let changed = false;
    for (const e of edges) {
      const candidate = (heightMap.get(e.to) ?? 0) + 1;
      if (candidate > (heightMap.get(e.from) ?? 0) && candidate < nodes.length) {
        heightMap.set(e.from, candidate);
        changed = true;
      }
    }
    if (!changed) {break;}
  }
  const maxHeight = Math.max(0, ...heightMap.values());
  const colCount = maxHeight + 1;
  const cols = Array.from({ length: colCount }, () => []);
  for (const n of nodes) {cols[maxHeight - (heightMap.get(n.id) ?? 0)].push(n);}

  const inDegree = new Map(nodes.map((n) => [n.id, 0]));
  for (const e of edges) {inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);}
  cols[colCount - 1].sort((a, b) => (inDegree.get(a.id) - inDegree.get(b.id)) || a.id.localeCompare(b.id));

  const rowPos = new Map();
  cols[colCount - 1].forEach((n, i) => rowPos.set(n.id, i));
  for (let ci = colCount - 2; ci >= 0; ci--) {
    cols[ci].sort((a, b) => {
      const avg = (id) => {
        const targets = edges.filter((e) => e.from === id && rowPos.has(e.to)).map((e) => ({ y: rowPos.get(e.to), deg: inDegree.get(e.to) ?? 1 }));
        const nonHub = targets.filter((t) => t.deg < 8);
        const list = nonHub.length ? nonHub : targets;
        return list.length ? list.reduce((s, t) => s + t.y, 0) / list.length : 999;
      };
      return (avg(a.id) - avg(b.id)) || a.id.localeCompare(b.id);
    });
    cols[ci].forEach((n, i) => rowPos.set(n.id, i));
  }

  const nodeW = 160, nodeH = 38, colGap = 68, rowGap = 16, padX = 24, padY = 24;
  const maxRows = Math.max(1, ...cols.map((c) => c.length));
  const width = padX * 2 + colCount * nodeW + (colCount - 1) * colGap;
  const height = padY * 2 + maxRows * nodeH + (maxRows - 1) * rowGap;

  const pos = new Map();
  cols.forEach((col, ci) => {
    const x = padX + ci * (nodeW + colGap);
    const colH = col.length * nodeH + Math.max(0, col.length - 1) * rowGap;
    const startY = padY + Math.round((height - padY * 2 - colH) / 2);
    col.forEach((n, ri) => pos.set(n.id, { x, y: startY + ri * (nodeH + rowGap), w: nodeW, h: nodeH, ci, n }));
  });

  const sortedEdges = [...edges].sort((a, b) => (a.status === "existing" ? 0 : 1) - (b.status === "existing" ? 0 : 1));
  const edgesSvg = sortedEdges
    .filter((e) => pos.has(e.from) && pos.has(e.to))
    .map((e) => {
      const a = pos.get(e.from), b = pos.get(e.to);
      const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = b.x - 4, y2 = b.y + b.h / 2;
      const span = Math.abs(b.ci - a.ci);
      const d = span <= 1
        ? \`M \${x1} \${y1} C \${x1 + (x2 - x1) * 0.48} \${y1}, \${x2 - (x2 - x1) * 0.48} \${y2}, \${x2} \${y2}\`
        : \`M \${x1} \${y1} Q \${(x1 + x2) / 2} \${(y1 + y2) / 2 + (y2 >= y1 ? 1 : -1) * Math.min(48, 16 * span)}, \${x2} \${y2}\`;
      const isAdded = e.status === "added", isRemoved = e.status === "removed";
      const stroke = isAdded ? "var(--good)" : isRemoved ? "var(--bad)" : "var(--fg)";
      const marker = isAdded ? "url(#svc-arr-added)" : isRemoved ? "url(#svc-arr-removed)" : "url(#svc-arr-exist)";
      const dash = isRemoved ? 'stroke-dasharray="5 3"' : "";
      return \`<path class="svc-edge" data-from="\${esc(e.from)}" data-to="\${esc(e.to)}" data-status="\${e.status}" data-orig-stroke="\${stroke}" data-orig-marker="\${marker}" d="\${d}" fill="none" stroke="\${stroke}" stroke-width="\${isAdded || isRemoved ? 2 : 1.1}" \${dash} opacity="\${isAdded || isRemoved ? 0.92 : 0.16}" marker-end="\${marker}" />\`;
    })
    .join("");

  const nodesSvg = [...pos.values()]
    .map(({ x, y, w, h, n }) => {
      const fill = n.status === "existing" ? "var(--bg)" : "var(--panel)";
      const dash = n.status === "removed" ? 'stroke-dasharray="4 3"' : "";
      const bar = n.status === "added" ? "var(--good)" : n.status === "modified" ? "var(--warn)" : n.status === "removed" ? "var(--bad)" : null;
      return \`
        <g class="svc-node" data-svc-id="\${esc(n.id)}">
          <rect x="\${x}" y="\${y}" width="\${w}" height="\${h}" rx="7" fill="\${fill}" stroke="var(--line-strong)" stroke-width="1" \${dash} />
          \${bar ? \`<rect x="\${x}" y="\${y + 1}" width="3.5" height="\${h - 2}" rx="2" fill="\${bar}" />\` : ""}
          <text x="\${x + 12}" y="\${y + 23}" fill="\${n.status === "existing" ? "var(--muted)" : "var(--fg)"}" font-size="12" font-weight="\${n.status === "existing" ? "500" : "650"}" font-family="var(--mono)">\${esc(n.id)}</text>
        </g>
      \`;
    })
    .join("");

  return \`
    <svg class="diagram" width="\${width}" height="\${height}" viewBox="0 0 \${width} \${height}">
      <defs>
        <marker id="svc-arr-added" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--good)"/></marker>
        <marker id="svc-arr-removed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--bad)"/></marker>
        <marker id="svc-arr-exist" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--fg)"/></marker>
        <marker id="svc-arr-hot" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--accent)"/></marker>
      </defs>
      \${edgesSvg}
      \${nodesSvg}
    </svg>
  \`;
}

function wireServiceDagHover(container) {
  const board = container.querySelector("#svc-board");
  if (!board) {return;}
  const nodes = board.querySelectorAll(".svc-node");
  const edges = board.querySelectorAll(".svc-edge");
  nodes.forEach((node) => {
    node.addEventListener("mouseenter", () => {
      const id = node.dataset.svcId;
      const connected = new Set([id]);
      edges.forEach((e) => {
        const hit = e.dataset.from === id || e.dataset.to === id;
        e.classList.toggle("hot", hit);
        e.classList.toggle("dim", !hit);
        if (hit) {
          connected.add(e.dataset.from); connected.add(e.dataset.to);
          if (e.dataset.status === "existing") {
            e.setAttribute("stroke", "var(--accent)"); e.setAttribute("marker-end", "url(#svc-arr-hot)");
          }
        } else {
          e.setAttribute("stroke", e.dataset.origStroke); e.setAttribute("marker-end", e.dataset.origMarker);
        }
      });
      nodes.forEach((n) => n.classList.toggle("dim", !connected.has(n.dataset.svcId)));
    });
    node.addEventListener("mouseleave", () => {
      nodes.forEach((n) => n.classList.remove("dim"));
      edges.forEach((e) => {
        e.classList.remove("hot", "dim");
        e.setAttribute("stroke", e.dataset.origStroke); e.setAttribute("marker-end", e.dataset.origMarker);
      });
    });
  });
}

function renderIpcSequences() {
  const kindLabel = (k) => (k === "channel" ? "live" : k);
  const svcStatusById = new Map(DATA.serviceGraph.nodes.map((n) => [n.id, n.status]));

  if (DATA.curatedSequences && DATA.curatedSequences.length > 0) {
    return \`
      <div class="toolbar" style="justify-content:flex-end">
        <div class="legend">
          <span class="legend-item"><span class="line-swatch" style="background:var(--fg)"></span>呼び出し</span>
          <span class="legend-item"><span class="line-swatch" style="border-top:2px dashed var(--fg)"></span>条件付き</span>
          <span class="legend-item"><span class="line-swatch" style="border-top:2px dotted var(--muted)"></span>戻り値</span>
        </div>
      </div>
      <div class="seq-list">
        \${DATA.curatedSequences.map((seq, sIdx) => \`
          <div class="seq-card st-\${seq.status || "existing"}" data-seq-card="\${sIdx}">
            <div class="seq-card-head">
              <div class="seq-card-title">
                <span class="link-row-name">\${esc(seq.channel)}</span>
                <span class="ipc-kind-tag">\${esc(kindLabel(seq.kind || "invoke"))}</span>
              </div>
              <span class="link-row-sig">\${esc(seq.signature || "")}</span>
            </div>
            <div class="seq-card-body">
              \${seq.summary ? \`<p class="seq-summary">\${esc(seq.summary)}</p>\` : ""}
              <div class="seq-hybrid">
                <div>\${buildCuratedSeqSvg(seq, svcStatusById)}</div>
                <div class="seq-notes">
                  \${seq.steps.map((st, idx) => \`
                    <div class="seq-note-row" data-step-idx="\${idx}">
                      \${st.condition ? \`<div class="seq-note-cond">[\${esc(st.condition)}]</div>\` : ""}
                      <div class="seq-note-text">\${esc(st.note || "")}</div>
                    </div>
                  \`).join("")}
                </div>
              </div>
            </div>
          </div>
        \`).join("")}
      </div>
    \`;
  }

  return \`
    <div class="toolbar">
      <label class="check-chip">
        <input type="checkbox" id="toggle-seq-infra" \${state.seqShowInfra ? "checked" : ""}>
        <span>infra も表示</span>
      </label>
      <div class="legend">
        <span class="legend-item"><span class="swatch" style="background:var(--good)"></span>新規</span>
        <span class="legend-item"><span class="swatch" style="background:var(--warn)"></span>変更</span>
        <span class="legend-item"><span class="swatch" style="background:var(--bad)"></span>削除</span>
        <span class="legend-item"><span class="line-swatch" style="background:var(--good)"></span>呼出追加</span>
        <span class="legend-item"><span class="line-swatch" style="border-top:2px dashed var(--bad)"></span>呼出削除</span>
      </div>
    </div>
    <div class="seq-list">
      \${DATA.serviceSequences.length ? DATA.serviceSequences.map((seq) => {
        const steps = seq.steps.filter((s) => state.seqShowInfra || s.targetKind !== "infra");
        return \`
          <div class="seq-card st-\${seq.status}">
            <div class="seq-card-head">
              <div class="seq-card-title">
                <span class="link-row-name">\${esc(seq.channel)}</span>
                <span class="ipc-kind-tag">\${esc(kindLabel(seq.kind))}</span>
              </div>
              <span class="link-row-sig">\${esc(seq.signature)}</span>
            </div>
            <div class="seq-card-body">\${buildStaticSeqSvg(steps, seq.laneStatuses)}</div>
          </div>
        \`;
      }).join("") : '<div class="empty">該当する IPC シーケンスがありません</div>'}
    </div>
  \`;
}

function buildCuratedSeqSvg(seq, svcStatusById) {
  const lanes = seq.lanes?.length ? seq.lanes : [...new Set(seq.steps.flatMap((s) => [s.from, s.to]))];
  const steps = seq.steps ?? [];
  const laneW = 200, padX = 18, headY = 6, headH = 28, startY = 48, rowH = 46;
  const width = padX * 2 + lanes.length * laneW;
  const height = startY + steps.length * rowH + 10;
  const laneX = (name) => padX + Math.max(0, lanes.indexOf(name)) * laneW + laneW / 2;

  const lanesSvg = lanes.map((name, laneIndex) => {
    const cx = laneX(name);
    const isEntry = laneIndex === 0;
    const isInfra = name === "infra";
    const st = svcStatusById.get(name) ?? "existing";
    const bar = st === "added" ? "var(--good)" : st === "modified" ? "var(--warn)" : st === "removed" ? "var(--bad)" : null;
    const boxW = Math.max(106, Math.min(156, name.length * 7.4 + 22));
    const fill = isEntry ? "var(--panel-2)" : st === "existing" ? "var(--bg)" : "var(--panel)";
    return \`
      <rect x="\${cx - boxW / 2}" y="\${headY}" width="\${boxW}" height="\${headH}" rx="6" fill="\${fill}" stroke="var(--line-strong)" stroke-width="1" \${isInfra ? 'stroke-dasharray="3 2"' : ""} />
      \${bar ? \`<rect x="\${cx - boxW / 2}" y="\${headY + 1}" width="3" height="\${headH - 2}" rx="1.5" fill="\${bar}" />\` : ""}
      <text x="\${cx}" y="\${headY + 18}" text-anchor="middle" fill="\${isInfra ? "var(--muted)" : "var(--fg)"}" font-size="11.5" font-weight="\${isEntry || st !== "existing" ? "650" : "500"}" font-family="var(--mono)">\${esc(name)}</text>
      <line x1="\${cx}" y1="\${headY + headH}" x2="\${cx}" y2="\${height - 6}" stroke="var(--line)" stroke-dasharray="3 4" />
    \`;
  }).join("");

  const stepsSvg = steps.map((s, idx) => {
    const y = startY + idx * rowH + 26;
    const x1 = laneX(s.from), x2 = laneX(s.to);
    const isReturn = s.kind === "return", isCond = Boolean(s.condition);
    const color = isReturn ? "var(--muted)" : "var(--fg)";
    const marker = isReturn ? "url(#cseq-arr-ret)" : "url(#cseq-arr-fg)";
    const dash = isReturn ? 'stroke-dasharray="2 3"' : isCond ? 'stroke-dasharray="5 3"' : "";
    const dir = x2 >= x1 ? 1 : -1;
    const estW = Math.max(40, s.action.length * 6.5 + 10);
    const labelX = Math.max(estW / 2 + 4, Math.min(width - estW / 2 - 4, (x1 + x2) / 2));
    return \`
      <g class="seq-step-row" data-step-idx="\${idx}">
        <rect x="0" y="\${startY + idx * rowH}" width="\${width}" height="\${rowH}" fill="transparent" />
        <circle cx="\${x1}" cy="\${y}" r="2.5" fill="\${color}" />
        <line x1="\${x1}" y1="\${y}" x2="\${x2 - dir * 5}" y2="\${y}" stroke="\${color}" stroke-width="1.5" \${dash} marker-end="\${marker}" />
        <rect x="\${labelX - estW / 2}" y="\${y - 19}" width="\${estW}" height="15" rx="3" fill="var(--bg)" />
        <text x="\${labelX}" y="\${y - 8}" text-anchor="middle" fill="\${color}" font-size="10.8" font-family="var(--mono)">\${esc(s.action)}</text>
      </g>
    \`;
  }).join("");

  return \`
    <svg class="diagram" width="\${width}" height="\${height}" viewBox="0 0 \${width} \${height}">
      <defs>
        <marker id="cseq-arr-fg" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--fg)"/></marker>
        <marker id="cseq-arr-ret" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--muted)"/></marker>
      </defs>
      \${lanesSvg}
      \${stepsSvg}
    </svg>
  \`;
}

function buildStaticSeqSvg(steps, laneStatuses) {
  if (!steps.length) {return '<div class="empty">サービス呼び出しなし</div>';}
  const mapLane = (name) => (name.startsWith("infra/") ? "infra" : name);
  const lanes = [];
  let hasInfra = false;
  const addLane = (name) => {
    const mapped = mapLane(name);
    if (mapped === "infra") { hasInfra = true; return; }
    if (!lanes.includes(mapped)) {lanes.push(mapped);}
  };
  addLane("IPC");
  for (const s of steps) { addLane(s.from); addLane(s.to); }
  if (hasInfra) {lanes.push("infra");}

  const laneW = 215, padX = 24, headY = 8, headH = 30, startY = 58, rowH = 38;
  const width = Math.max(460, padX * 2 + lanes.length * laneW);
  const height = startY + steps.length * rowH + 16;
  const laneX = (name) => padX + lanes.indexOf(mapLane(name)) * laneW + laneW / 2;

  const lanesSvg = lanes.map((name) => {
    const cx = laneX(name), isIpc = name === "IPC", isInfra = name === "infra";
    const st = laneStatuses?.[name] ?? "existing";
    const bar = st === "added" ? "var(--good)" : st === "modified" ? "var(--warn)" : st === "removed" ? "var(--bad)" : null;
    const boxW = Math.max(116, Math.min(172, name.length * 7.6 + 24));
    const fill = isIpc ? "var(--panel-2)" : st === "existing" ? "var(--bg)" : "var(--panel)";
    return \`
      <rect x="\${cx - boxW / 2}" y="\${headY}" width="\${boxW}" height="\${headH}" rx="6" fill="\${fill}" stroke="var(--line-strong)" stroke-width="1" \${isInfra ? 'stroke-dasharray="3 2"' : ""} />
      \${bar ? \`<rect x="\${cx - boxW / 2}" y="\${headY + 1}" width="3" height="\${headH - 2}" rx="1.5" fill="\${bar}" />\` : ""}
      <text x="\${cx}" y="\${headY + 19}" text-anchor="middle" fill="\${isInfra ? "var(--muted)" : "var(--fg)"}" font-size="11.5" font-weight="\${isIpc || st !== "existing" ? "650" : "500"}" font-family="var(--mono)">\${esc(name)}</text>
      <line x1="\${cx}" y1="\${headY + headH}" x2="\${cx}" y2="\${height - 8}" stroke="var(--line)" stroke-dasharray="3 4" />
    \`;
  }).join("");

  const stepsSvg = steps.map((s, idx) => {
    const y = startY + idx * rowH + 10, x1 = laneX(s.from), x2 = laneX(s.to);
    const isAdded = s.status === "added", isRemoved = s.status === "removed";
    const color = isAdded ? "var(--good)" : isRemoved ? "var(--bad)" : "var(--fg)";
    const marker = isAdded ? "url(#sseq-arr-added)" : isRemoved ? "url(#sseq-arr-removed)" : "url(#sseq-arr-exist)";
    const dash = isRemoved ? 'stroke-dasharray="5 3"' : "";
    const label = s.to.startsWith("infra/") ? \`\${s.to.slice(6)}.\${s.method}()\` : \`\${s.method}()\`;
    const dir = x2 >= x1 ? 1 : -1;
    return \`
      <circle cx="\${x1}" cy="\${y}" r="2.8" fill="\${color}" />
      <line x1="\${x1}" y1="\${y}" x2="\${x2 - dir * 5}" y2="\${y}" stroke="\${color}" stroke-width="1.6" \${dash} marker-end="\${marker}" />
      <text x="\${(x1 + x2) / 2}" y="\${y - 7}" text-anchor="middle" fill="\${isRemoved ? "var(--bad)" : "var(--fg)"}" font-size="11" font-family="var(--mono)" \${isRemoved ? 'text-decoration="line-through"' : ""}>\${esc(label)}</text>
    \`;
  }).join("");

  return \`
    <svg class="diagram" width="\${width}" height="\${height}" viewBox="0 0 \${width} \${height}">
      <defs>
        <marker id="sseq-arr-added" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--good)"/></marker>
        <marker id="sseq-arr-removed" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--bad)"/></marker>
        <marker id="sseq-arr-exist" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto"><path d="M 0 1 L 10 5 L 0 9 z" fill="var(--fg)"/></marker>
      </defs>
      \${lanesSvg}
      \${stepsSvg}
    </svg>
  \`;
}

function wireCuratedSeqHover(container) {
  container.querySelectorAll("[data-seq-card]").forEach((card) => {
    const toggle = (idx, on) => {
      card.querySelectorAll(\`[data-step-idx="\${idx}"]\`).forEach((el) => el.classList.toggle("hot", on));
    };
    card.querySelectorAll("[data-step-idx]").forEach((el) => {
      const idx = el.dataset.stepIdx;
      el.addEventListener("mouseenter", () => toggle(idx, true));
      el.addEventListener("mouseleave", () => toggle(idx, false));
    });
  });
}

function renderMain() {
  const el = document.getElementById("main");
  const views = {
    metrics: renderMetrics,
    "comp-ipc": renderCompIpc,
    "service-deps": renderServiceDeps,
    "ipc-seq": renderIpcSequences,
  };
  el.innerHTML = (views[state.tab] ?? renderMetrics)();

  wireCompIpcBoard(el);
  wireServiceDagHover(el);
  wireCuratedSeqHover(el);

  el.querySelector("#toggle-parent-comps")?.addEventListener("change", (e) => {
    state.showParentComps = e.target.checked;
    renderMain();
  });
  el.querySelector("#toggle-svc-all")?.addEventListener("change", (e) => {
    state.svcShowAll = e.target.checked;
    renderMain();
  });
  el.querySelector("#toggle-seq-infra")?.addEventListener("change", (e) => {
    state.seqShowInfra = e.target.checked;
    renderMain();
  });
}

initHeader();
renderTabs();
renderMain();
</script>
</body>
</html>`;
}

function escapeHtml(s) {
  return String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
