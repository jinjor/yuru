#!/usr/bin/env node

// コードの複雑さの指標を測る。構造を変える前後で値を比べ、良くなったかを確かめるための道具。
// 指標は合計ではなく分布（最大・上位 10%）で見る。ファイルを分けても合計は減らないため。

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  listSourceFiles,
  moduleSpecifiers,
  parseSourceFile,
  resolveRelativeModule,
} from "./source-files.mjs";

const FUNCTION_TYPES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);
const LOOP_TYPES = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);
const REACT_HOOKS = [
  "useEffect",
  "useLayoutEffect",
  "useState",
  "useReducer",
  "useRef",
  "useMemo",
  "useCallback",
];
const TS_SUPPRESSION_PATTERN = /@ts-(ignore|expect-error|nocheck)\b/;

function isNode(value) {
  return value !== null && typeof value === "object" && typeof value.type === "string";
}

function childEntries(node) {
  const entries = [];
  for (const [key, value] of Object.entries(node)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isNode(item)) {
          entries.push([key, item]);
        }
      }
    } else if (isNode(value)) {
      entries.push([key, value]);
    }
  }
  return entries;
}

function lineStarts(text) {
  const starts = [0];
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "\n") {
      starts.push(index + 1);
    }
  }
  return starts;
}

function lineOf(starts, offset) {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (starts[middle] <= offset) {
      low = middle;
    } else {
      high = middle - 1;
    }
  }
  return low + 1;
}

function propertyKeyName(key) {
  if (!key) {
    return null;
  }
  return key.name ?? (typeof key.value === "string" ? key.value : null);
}

function calleeName(callee) {
  if (callee.type === "Identifier") {
    return callee.name;
  }
  if (callee.type === "MemberExpression" && !callee.computed) {
    return callee.property.name;
  }
  return null;
}

// 認知的複雑度（SonarSource の定義を簡略化したもの）と循環的複雑度を、関数を単位に数える。
// 関数の中で定義された関数（コールバックなど）は、外側の関数の一部として深さを 1 つ増やして数える。
function measureFunctions(program, starts) {
  const functions = [];

  function addStructure(context, increment) {
    context.unit.cognitive += increment;
    context.unit.cyclomatic += 1;
    context.unit.maxNesting = Math.max(context.unit.maxNesting, context.nesting + 1);
  }

  function visitChildren(node, context, nestedKeys = new Set()) {
    for (const [key, child] of childEntries(node)) {
      const nesting = context.unit && nestedKeys.has(key) ? context.nesting + 1 : context.nesting;
      visit(child, node, { ...context, nesting });
    }
  }

  function visitIf(node, parent, context) {
    const isElseIf = parent?.type === "IfStatement" && parent.alternate === node;
    addStructure(context, isElseIf ? 1 : 1 + context.nesting);
    visit(node.test, node, context);
    visit(node.consequent, node, { ...context, nesting: context.nesting + 1 });
    if (!node.alternate) {
      return;
    }
    if (node.alternate.type === "IfStatement") {
      visit(node.alternate, node, context);
      return;
    }
    context.unit.cognitive += 1;
    visit(node.alternate, node, { ...context, nesting: context.nesting + 1 });
  }

  function visit(node, parent, context) {
    if (FUNCTION_TYPES.has(node.type)) {
      if (!context.unit) {
        const name = node.id?.name ?? context.nameHint ?? "(anonymous)";
        const unit = {
          name: context.className ? `${context.className}.${name}` : name,
          startLine: lineOf(starts, node.start),
          endLine: lineOf(starts, node.end),
          cognitive: 0,
          cyclomatic: 1,
          maxNesting: 0,
        };
        unit.lines = unit.endLine - unit.startLine + 1;
        functions.push(unit);
        visitChildren(node, { unit, nesting: 0 });
        return;
      }
      visitChildren(node, { ...context, nesting: context.nesting + 1 });
      return;
    }

    if (!context.unit) {
      if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
        visitChildren(node, { ...context, className: node.id?.name ?? context.nameHint });
        return;
      }
      if (node.type === "VariableDeclarator") {
        visitChildren(node, { ...context, nameHint: node.id?.name ?? null });
        return;
      }
      if (["MethodDefinition", "PropertyDefinition", "Property"].includes(node.type)) {
        visitChildren(node, { ...context, nameHint: propertyKeyName(node.key) });
        return;
      }
      visitChildren(node, context);
      return;
    }

    if (node.type === "IfStatement") {
      visitIf(node, parent, context);
      return;
    }
    if (node.type === "ConditionalExpression") {
      addStructure(context, 1 + context.nesting);
      visitChildren(node, context, new Set(["consequent", "alternate"]));
      return;
    }
    if (node.type === "SwitchStatement") {
      context.unit.cognitive += 1 + context.nesting;
      context.unit.maxNesting = Math.max(context.unit.maxNesting, context.nesting + 1);
      context.unit.cyclomatic += node.cases.filter((switchCase) => switchCase.test).length;
      visitChildren(node, context, new Set(["cases"]));
      return;
    }
    if (LOOP_TYPES.has(node.type)) {
      addStructure(context, 1 + context.nesting);
      visitChildren(node, context, new Set(["body"]));
      return;
    }
    if (node.type === "CatchClause") {
      addStructure(context, 1 + context.nesting);
      visitChildren(node, context, new Set(["body"]));
      return;
    }
    if (node.type === "LogicalExpression") {
      context.unit.cyclomatic += 1;
      const continuesSequence =
        parent?.type === "LogicalExpression" && parent.operator === node.operator;
      if (!continuesSequence) {
        context.unit.cognitive += 1;
      }
    }
    visitChildren(node, context);
  }

  visit(program, null, { unit: null, nesting: 0 });
  return functions;
}

function measureNodes(program) {
  const hooks = Object.fromEntries(REACT_HOOKS.map((name) => [name, 0]));
  const looseness = { any: 0, asAssertion: 0, nonNullAssertion: 0, tsSuppression: 0 };

  function visit(node) {
    if (node.type === "CallExpression") {
      const name = calleeName(node.callee);
      if (name in hooks) {
        hooks[name] += 1;
      }
    } else if (node.type === "TSAnyKeyword") {
      looseness.any += 1;
    } else if (node.type === "TSAsExpression" || node.type === "TSTypeAssertion") {
      const isConstAssertion =
        node.typeAnnotation.type === "TSTypeReference" &&
        node.typeAnnotation.typeName.name === "const";
      if (!isConstAssertion) {
        looseness.asAssertion += 1;
      }
    } else if (node.type === "TSNonNullExpression") {
      looseness.nonNullAssertion += 1;
    }
    for (const [, child] of childEntries(node)) {
      visit(child);
    }
  }

  visit(program);
  return { hooks, looseness };
}

function exportedNames(parseResult) {
  const names = [];
  for (const declaration of parseResult.module.staticExports) {
    for (const entry of declaration.entries) {
      if (entry.exportName.kind === "Name") {
        names.push(entry.exportName.name);
      } else if (entry.exportName.kind === "Default") {
        names.push("default");
      }
    }
  }
  return names;
}

// 他のモジュールがどの名前を import しているか。名前空間 import と export * は「全部使う」とみなす。
function importedNamesByModule(parsedFiles, sourceFiles) {
  const usage = new Map();

  function use(modulePath, name) {
    if (!modulePath) {
      return;
    }
    if (!usage.has(modulePath)) {
      usage.set(modulePath, new Set());
    }
    usage.get(modulePath).add(name);
  }

  for (const { filePath, parseResult } of parsedFiles) {
    for (const declaration of parseResult.module.staticImports) {
      const target = resolveRelativeModule(filePath, declaration.moduleRequest.value, sourceFiles);
      for (const entry of declaration.entries) {
        const kind = entry.importName.kind;
        use(target, kind === "Name" ? entry.importName.name : kind === "Default" ? "default" : "*");
      }
    }
    for (const declaration of parseResult.module.staticExports) {
      for (const entry of declaration.entries) {
        if (!entry.moduleRequest) {
          continue;
        }
        const target = resolveRelativeModule(filePath, entry.moduleRequest.value, sourceFiles);
        const kind = entry.importName.kind;
        use(target, kind === "Name" ? entry.importName.name : "*");
      }
    }
    for (const specifier of moduleSpecifiers(parseResult)) {
      const isStatic =
        parseResult.module.staticImports.some((item) => item.moduleRequest.value === specifier) ||
        parseResult.module.staticExports.some((item) =>
          item.entries.some((entry) => entry.moduleRequest?.value === specifier),
        );
      if (!isStatic) {
        use(resolveRelativeModule(filePath, specifier, sourceFiles), "*");
      }
    }
  }

  return usage;
}

// main/git/diff.ts → "main/git"、main/service.ts → "main"。
function areaOf(rootDirectory, filePath) {
  const parts = path.relative(rootDirectory, filePath).split(path.sep);
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}

export function measure(rootDirectory, importerDirectories = []) {
  const root = path.resolve(rootDirectory);
  const measuredFiles = listSourceFiles(root);
  const importerFiles = importerDirectories
    .filter((directory) => fs.existsSync(directory))
    .flatMap((directory) => listSourceFiles(path.resolve(directory)));
  const allFiles = [...measuredFiles, ...importerFiles];
  const sourceFiles = new Set(allFiles);
  const measured = new Set(measuredFiles);

  const parsedFiles = allFiles.map((filePath) => {
    const text = fs.readFileSync(filePath, "utf8");
    return { filePath, text, parseResult: parseSourceFile(filePath, text) };
  });
  const usage = importedNamesByModule(parsedFiles, sourceFiles);

  const files = [];
  const fanIn = new Map();
  const areaEdges = new Map();
  for (const { filePath, text, parseResult } of parsedFiles) {
    if (!measured.has(filePath)) {
      continue;
    }
    const relativePath = path.relative(root, filePath);
    const starts = lineStarts(text);
    const imports = new Set(
      moduleSpecifiers(parseResult)
        .map((specifier) => resolveRelativeModule(filePath, specifier, sourceFiles))
        .filter((target) => target && measured.has(target)),
    );
    for (const target of imports) {
      fanIn.set(target, (fanIn.get(target) ?? 0) + 1);
      const from = areaOf(root, filePath);
      const to = areaOf(root, target);
      if (from !== to) {
        const key = `${from}\0${to}`;
        const edge = areaEdges.get(key) ?? { from, to, imports: 0 };
        edge.imports += 1;
        areaEdges.set(key, edge);
      }
    }
    const used = usage.get(filePath) ?? new Set();
    const exports = exportedNames(parseResult);
    const { hooks, looseness } = measureNodes(parseResult.program);
    looseness.tsSuppression = parseResult.comments.filter((comment) =>
      TS_SUPPRESSION_PATTERN.test(comment.value),
    ).length;
    files.push({
      path: relativePath,
      lines: starts.length - (text.endsWith("\n") ? 1 : 0),
      functions: measureFunctions(parseResult.program, starts),
      fanOut: imports.size,
      exports: exports.length,
      unusedExports: used.has("*") ? [] : exports.filter((name) => !used.has(name)),
      hooks,
      looseness,
    });
  }
  for (const file of files) {
    file.fanIn = fanIn.get(path.join(root, file.path)) ?? 0;
  }

  return {
    files,
    areaEdges: [...areaEdges.values()],
  };
}

function percentile(values, ratio) {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(ratio * (sorted.length - 1))];
}

function distribution(values, threshold) {
  return {
    max: Math.max(0, ...values),
    p90: percentile(values, 0.9),
    overThreshold: values.filter((value) => value > threshold).length,
  };
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0);
}

export function summarize(metrics) {
  const { files } = metrics;
  const functions = files.flatMap((file) => file.functions);
  return {
    files: files.length,
    lines: sum(files.map((file) => file.lines)),
    // 関数を分けただけで 1 関数あたりの値は下がる。個数と合計を並べて、分けただけかを見分ける。
    functions: functions.length,
    cognitiveTotal: sum(functions.map((fn) => fn.cognitive)),
    cyclomaticTotal: sum(functions.map((fn) => fn.cyclomatic)),
    fileLines: distribution(
      files.map((file) => file.lines),
      300,
    ),
    functionLines: distribution(
      functions.map((fn) => fn.lines),
      50,
    ),
    cognitive: distribution(
      functions.map((fn) => fn.cognitive),
      15,
    ),
    cyclomatic: distribution(
      functions.map((fn) => fn.cyclomatic),
      10,
    ),
    nesting: distribution(
      functions.map((fn) => fn.maxNesting),
      4,
    ),
    fanOut: distribution(
      files.map((file) => file.fanOut),
      15,
    ),
    areaEdges: metrics.areaEdges.length,
    exports: sum(files.map((file) => file.exports)),
    unusedExports: sum(files.map((file) => file.unusedExports.length)),
    hooks: Object.fromEntries(
      REACT_HOOKS.map((name) => [name, sum(files.map((file) => file.hooks[name]))]),
    ),
    looseness: Object.fromEntries(
      Object.keys(files[0]?.looseness ?? {}).map((name) => [
        name,
        sum(files.map((file) => file.looseness[name])),
      ]),
    ),
  };
}

function top(items, score, count = 10) {
  return [...items].sort((a, b) => score(b) - score(a)).slice(0, count);
}

function printReport(metrics) {
  const summary = summarize(metrics);
  const functions = metrics.files.flatMap((file) =>
    file.functions.map((fn) => ({ ...fn, file: file.path })),
  );
  const lines = [];
  const section = (title, rows) => {
    lines.push("", `## ${title}`, ...rows);
  };
  const where = (fn) => `${fn.file}:${fn.startLine} ${fn.name}`;
  const dist = (value) =>
    `最大 ${value.max} / 上位10% ${value.p90} / 基準超え ${value.overThreshold}`;

  section("概要", [
    `ファイル ${summary.files} / 行 ${summary.lines} / 関数 ${summary.functions}`,
    `複雑度の合計: 認知的 ${summary.cognitiveTotal} / 循環的 ${summary.cyclomaticTotal}`,
    `ファイルの行数（基準 300）: ${dist(summary.fileLines)}`,
    `関数の行数（基準 50）: ${dist(summary.functionLines)}`,
    `認知的複雑度（基準 15）: ${dist(summary.cognitive)}`,
    `循環的複雑度（基準 10）: ${dist(summary.cyclomatic)}`,
    `ネストの深さ（基準 4）: ${dist(summary.nesting)}`,
    `import 先の数（基準 15）: ${dist(summary.fanOut)}`,
    `ディレクトリ間の import の向き: ${summary.areaEdges} 本`,
    `export ${summary.exports} / 使われていない export ${summary.unusedExports}`,
    `フック: ${Object.entries(summary.hooks)
      .map(([name, count]) => `${name} ${count}`)
      .join(" / ")}`,
    `型のゆるさ: ${Object.entries(summary.looseness)
      .map(([name, count]) => `${name} ${count}`)
      .join(" / ")}`,
  ]);
  section(
    "長いファイル",
    top(metrics.files, (file) => file.lines).map((file) => `${file.lines}\t${file.path}`),
  );
  section(
    "長い関数",
    top(functions, (fn) => fn.lines).map((fn) => `${fn.lines}\t${where(fn)}`),
  );
  section(
    "認知的複雑度の高い関数（循環的複雑度・ネスト）",
    top(functions, (fn) => fn.cognitive).map(
      (fn) => `${fn.cognitive}\t(${fn.cyclomatic}, ${fn.maxNesting})\t${where(fn)}`,
    ),
  );
  section(
    "import 先の多いモジュール",
    top(metrics.files, (file) => file.fanOut).map((file) => `${file.fanOut}\t${file.path}`),
  );
  section(
    "import 元の多いモジュール",
    top(metrics.files, (file) => file.fanIn).map((file) => `${file.fanIn}\t${file.path}`),
  );
  section(
    "ディレクトリ間の import の多い組",
    top(metrics.areaEdges, (edge) => edge.imports).map(
      (edge) => `${edge.imports}\t${edge.from} -> ${edge.to}`,
    ),
  );
  section(
    "useEffect の多いファイル（useState・useRef）",
    top(metrics.files, (file) => file.hooks.useEffect)
      .filter((file) => file.hooks.useEffect > 0)
      .map(
        (file) =>
          `${file.hooks.useEffect}\t(${file.hooks.useState}, ${file.hooks.useRef})\t${file.path}`,
      ),
  );
  section(
    "型のゆるさの多いファイル（any・as・!・ts-ignore）",
    top(metrics.files, (file) => sum(Object.values(file.looseness)))
      .filter((file) => sum(Object.values(file.looseness)) > 0)
      .map(
        (file) =>
          `${sum(Object.values(file.looseness))}\t(${Object.values(file.looseness).join(", ")})\t${file.path}`,
      ),
  );
  section(
    "使われていない export の多いファイル",
    top(metrics.files, (file) => file.unusedExports.length)
      .filter((file) => file.unusedExports.length > 0)
      .map(
        (file) => `${file.unusedExports.length}\t${file.path}: ${file.unusedExports.join(", ")}`,
      ),
  );
  console.log(lines.join("\n").trimStart());
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : null;
if (invokedUrl === import.meta.url) {
  const args = process.argv.slice(2);
  const jsonIndex = args.indexOf("--json");
  const jsonPath = jsonIndex >= 0 ? args[jsonIndex + 1] : null;
  const positional =
    jsonIndex >= 0
      ? args.filter((_, index) => index !== jsonIndex && index !== jsonIndex + 1)
      : args;
  const rootDirectory = positional[0] ?? "src";
  const measured = measure(rootDirectory, ["test"]);
  // 表示するパスは、カレントディレクトリ（worktree のルート）からの相対パスにする。
  const prefix = path.relative(process.cwd(), path.resolve(rootDirectory));
  const metrics = {
    files: measured.files.map((file) => ({ ...file, path: path.join(prefix, file.path) })),
    areaEdges: measured.areaEdges.map((edge) => ({
      ...edge,
      from: path.join(prefix, edge.from),
      to: path.join(prefix, edge.to),
    })),
  };
  if (jsonPath) {
    fs.writeFileSync(
      jsonPath,
      `${JSON.stringify({ summary: summarize(metrics), ...metrics }, null, 2)}\n`,
    );
  }
  printReport(metrics);
}
