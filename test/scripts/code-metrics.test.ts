import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import {
  diffSnapshots,
  formatSnapshotDiff,
  measure,
  summarize,
  toSnapshot,
} from "../../scripts/quality/metrics/code-metrics.mjs";
import { lintRules } from "../../scripts/quality/lint/rules.mjs";

function createSourceTree(t: TestContext, files: Record<string, string>): string {
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-metrics-"));
  t.onTestFinished(() => {
    fs.rmSync(rootDirectory, { recursive: true, force: true });
  });
  for (const [relativePath, contents] of Object.entries(files)) {
    const filePath = path.join(rootDirectory, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, contents);
  }
  return rootDirectory;
}

type Metrics = ReturnType<typeof measure>;

function functionNamed(metrics: Metrics, name: string) {
  return metrics.files.flatMap((file) => file.functions).find((fn) => fn.name === name);
}

test("認知的複雑度は分岐ごとに深さを足して数える", (t) => {
  const root = createSourceTree(t, {
    "a.ts": [
      "export function f(items: number[], flag: boolean) {",
      "  for (const item of items) {", // +1
      "    if (item > 0 && flag) {", // +2 (深さ 1) と && の +1
      "      return item;",
      "    } else if (item < 0) {", // +1
      "      return -item;",
      "    } else {", // +1
      "      continue;",
      "    }",
      "  }",
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  });

  const fn = functionNamed(measure(root), "f");

  assert.equal(fn.cognitive, 6);
  assert.equal(fn.cyclomatic, 5);
  assert.equal(fn.maxNesting, 2);
  assert.equal(fn.lines, 12);
});

test("同じ演算子の連なりは 1 つ、違う演算子に変わるたびに 1 つ数える", (t) => {
  const root = createSourceTree(t, {
    "a.ts": [
      "export const same = (a: boolean, b: boolean, c: boolean) => a && b && c;",
      "export const mixed = (a: boolean, b: boolean, c: boolean) => (a && b) || c;",
      "",
    ].join("\n"),
  });
  const metrics = measure(root);

  assert.equal(functionNamed(metrics, "same").cognitive, 1);
  assert.equal(functionNamed(metrics, "mixed").cognitive, 2);
});

test("関数の中の関数は外側の関数に含め、深さを 1 つ増やす", (t) => {
  const root = createSourceTree(t, {
    "a.ts": [
      "export function outer(items: number[]) {",
      "  return items.map((item) => (item > 0 ? item : 0));", // 深さ 1 の三項演算子で +2
      "}",
      "",
    ].join("\n"),
  });
  const metrics = measure(root);

  assert.equal(metrics.files[0].functions.length, 1);
  assert.equal(functionNamed(metrics, "outer").cognitive, 2);
});

test("クラスのメソッドはクラス名付きで数える", (t) => {
  const root = createSourceTree(t, {
    "a.ts": "export class Service {\n  run() {\n    return 1;\n  }\n}\n",
  });

  assert.ok(functionNamed(measure(root), "Service.run"));
});

test("日本語を含むファイルでも行番号を正しく数える", (t) => {
  const root = createSourceTree(t, {
    "a.ts": "// 日本語のコメント\n// もう一行\nexport function f() {\n  return 1;\n}\n",
  });

  const fn = functionNamed(measure(root), "f");

  assert.equal(fn.startLine, 3);
  assert.equal(fn.lines, 3);
});

test("ほかのモジュールから import されていない export を見つける", (t) => {
  const root = createSourceTree(t, {
    "a.ts": "export const used = 1;\nexport const unused = 2;\n",
    "b.ts": 'import { used } from "./a.js";\nexport const value = used;\n',
  });

  const fileA = measure(root).files.find((file) => file.path === "a.ts");

  assert.deepEqual(fileA?.unusedExports, ["unused"]);
});

test("同じファイルの中でも使われている export された関数を見つけ、テストからしか import されないものは数えない", (t) => {
  const root = createSourceTree(t, {
    "src/a.ts": [
      "export function helper() { return 1; }",
      "export function main() { return helper(); }",
      "export const arrow = () => main();",
      "const handlers = { arrow };",
      "export function recursive(n: number): number { return n === 0 ? 0 : recursive(n - 1); }",
      "export function shadowed() { return 1; }",
      "export function user(shadowed: () => number) { return shadowed(); }",
      "export function typed() { return 1; }",
      "type Typed = ReturnType<typeof typed>;",
      "function viaSpecifier() { return 1; }",
      "export { viaSpecifier };",
      "export function testedOnly() { return 1; }",
      "export function unimported() { return testedOnly(); }",
      "export function lonely() { return 1; }",
      "export function caller() { return lonely(); }",
      "export const value = 1;",
      "export const doubled = value * 2;",
      "",
    ].join("\n"),
    "src/b.tsx": [
      "export function Row() { return <div />; }",
      "export function List() { return <Row />; }",
      "",
    ].join("\n"),
    "src/use.ts": [
      'import { helper, main, arrow, recursive, shadowed, typed, viaSpecifier } from "./a.js";',
      'import { Row, List } from "./b.js";',
      "export const all = [helper, main, arrow, recursive, shadowed, typed, viaSpecifier, Row, List];",
      "",
    ].join("\n"),
    "test/a.test.mjs": 'import { testedOnly } from "../src/a.ts";\nexport const t = testedOnly;\n',
  });

  const metrics = measure(path.join(root, "src"), [path.join(root, "test")]);
  const usedInFile = (name: string) =>
    metrics.files.find((file) => file.path === name)?.exportedFunctionsUsedInFile;

  // testedOnly はテストからしか import されない偽の export なので数えない。lonely はどこからも
  // import されていないが、export ではあるので数える。
  assert.deepEqual(usedInFile("a.ts"), ["helper", "main", "arrow", "lonely"]);
  assert.deepEqual(usedInFile("b.tsx"), ["Row"]);
  assert.equal(summarize(metrics).exportedFunctionsUsedInFile, 5);
});

test("import() は分割代入した名前だけを使ったとみなす", (t) => {
  const root = createSourceTree(t, {
    "a.ts": "export const used = 1;\nexport const unused = 2;\n",
    "b.ts": 'const { used } = await import("./a.js");\nexport const value = used;\n',
  });

  const fileA = measure(root).files.find((file) => file.path === "a.ts");

  assert.deepEqual(fileA?.unusedExports, ["unused"]);
});

test("自分のクラスの中でも使われている公開メソッドを見つけ、テストからしか使われないものは数えない", (t) => {
  const root = createSourceTree(t, {
    "src/store.ts": [
      "export class Store {",
      "  load() { return this.read() + this.testedOnly() + this.lonely(); }",
      "  read() { return 1; }",
      "  testedOnly() { return 1; }",
      "  lonely() { return 1; }",
      "  again(n: number): number { return n === 0 ? 0 : this.again(n - 1); }",
      "  private hidden() { return this.read(); }",
      "}",
      "",
    ].join("\n"),
    "src/use.ts": [
      'import { Store } from "./store.js";',
      "const store = new Store();",
      "export const values = [store.load(), store.read(), store.again(1)];",
      "",
    ].join("\n"),
    "test/store.test.mjs": [
      'import { Store } from "../src/store.ts";',
      "const store = new Store();",
      "export const t = store.testedOnly();",
      "",
    ].join("\n"),
  });

  const metrics = measure(path.join(root, "src"), [path.join(root, "test")]);
  const store = metrics.files.find((file) => file.path === "store.ts");

  // again は自分の中からしか呼ばれない。testedOnly はテストからしか使われない偽の公開メソッド。
  assert.deepEqual(store?.publicMethodsUsedInClass, ["Store.read", "Store.lonely"]);
  assert.equal(summarize(metrics).publicMethodsUsedInClass, 2);
});

test("クラスのフィールドを数え、static と関数を入れるプロパティは数えない", (t) => {
  const root = createSourceTree(t, {
    "a.ts": [
      "export class Many {",
      ...Array.from({ length: 6 }, (_, index) => `  private f${index} = ${index};`),
      "  private timer: number | null = null;",
      "  static count = 0;",
      "  handle = () => 1;",
      "  constructor(private readonly name: string, other: number) {}",
      "}",
      "export class Few {",
      "  private value = 1;",
      "}",
      "",
    ].join("\n"),
  });

  const metrics = measure(root);

  assert.deepEqual(metrics.files[0]?.classFields, [
    { name: "Many", fields: 8 },
    { name: "Few", fields: 1 },
  ]);
  assert.deepEqual(summarize(metrics).classFields, { max: 8, p90: 1, overThreshold: 1 });
});

test("機能・基盤のまとまり間の import を数える", (t) => {
  const root = createSourceTree(t, {
    "main/git/a.ts": "export const a = 1;\n",
    "main/repos/b.ts": 'import { a } from "../git/a.js";\nexport const b = a;\n',
    "main/services/alpha/index.ts": "export const alpha = 1;\n",
    "main/services/beta/index.ts": 'import { alpha } from "../alpha/index.js";\nexport const beta = alpha;\n',
    "renderer/components/Panel/Child/index.ts": "export const Child = 1;\n",
    "renderer/components/Panel/Panel.tsx":
      'import { Child } from "./Child/index.js";\nimport { Badge } from "../Badge/index.js";\nexport const Panel = [Child, Badge];\n',
    "renderer/components/Badge/index.ts": "export const Badge = 1;\n",
  });

  const metrics = measure(root);

  assert.deepEqual(
    [...metrics.areaEdges].sort((x, y) => `${x.from}->${x.to}`.localeCompare(`${y.from}->${y.to}`)),
    [
      { from: "main/repos", to: "main/git", imports: 1 },
      { from: "main/services/beta", to: "main/services/alpha", imports: 1 },
      { from: "renderer/components/Panel", to: "renderer/components/Badge", imports: 1 },
    ],
  );
  assert.equal(
    metrics.files.find((file) => file.path === path.join("main", "git", "a.ts"))?.fanIn,
    1,
  );
});

test("renderer の画面の場所のフォルダどうしで、import をたどると互いに届く組を数える", (t) => {
  const root = createSourceTree(t, {
    // worktrees → sessions → github → worktrees の循環。lib はどこからも使われてよい。
    "renderer/worktrees/View.tsx":
      'import { Bar } from "../sessions/Bar.js";\nexport const View = Bar;\n',
    "renderer/sessions/Bar.tsx":
      'import { Badge } from "../github/Badge.js";\nexport const Bar = Badge;\n',
    "renderer/github/Badge.tsx":
      'import type { View } from "../worktrees/View.js";\nimport { id } from "../lib/id.js";\nexport const Badge: typeof View | typeof id = id;\n',
    "renderer/lib/id.ts": "export const id = 1;\n",
    "renderer/preview/Panel.tsx": 'import { id } from "../lib/id.js";\nexport const Panel = id;\n',
  });

  const metrics = measure(root);

  assert.deepEqual(metrics.rendererFolderCycles, [
    ["renderer/github", "renderer/sessions"],
    ["renderer/github", "renderer/worktrees"],
    ["renderer/sessions", "renderer/worktrees"],
  ]);
  assert.equal(summarize(metrics).rendererFolderCycles, 3);
});

test("import し合うファイルが同じディレクトリにあるほど、ディレクトリのモジュール性が高い", (t) => {
  // a1・a2 と b1・b2 が、それぞれ import し合っている。
  const grouped = createSourceTree(t, {
    "a/a1.ts": 'import { a2 } from "./a2.js";\nexport const a1 = a2;\n',
    "a/a2.ts": "export const a2 = 1;\n",
    "b/b1.ts": 'import { b2 } from "./b2.js";\nexport const b1 = b2;\n',
    "b/b2.ts": "export const b2 = 1;\n",
  });
  // 同じつながりのまま、置き場所だけを入れ違えた。
  const scattered = createSourceTree(t, {
    "a/a1.ts": 'import { a2 } from "../b/a2.js";\nexport const a1 = a2;\n',
    "b/a2.ts": "export const a2 = 1;\n",
    "b/b1.ts": 'import { b2 } from "../a/b2.js";\nexport const b1 = b2;\n',
    "a/b2.ts": "export const b2 = 1;\n",
  });

  assert.equal(summarize(measure(grouped)).directoryModularity, 0.5);
  assert.equal(summarize(measure(scattered)).directoryModularity, -0.5);
});

test("機能・基盤単位と機能間のモジュール性はサブディレクトリ統合と基盤・入口除外を反映する", (t) => {
  const root = createSourceTree(t, {
    "renderer/preview/editor/a.ts": "export const a = 1;\n",
    "renderer/preview/b.ts": [
      'import { a } from "./editor/a.js";',
      'import { lib } from "../lib/helper.js";',
      "export const b = a + lib;",
      "",
    ].join("\n"),
    "renderer/topics/t1.ts": "export const t1 = 1;\n",
    "renderer/topics/t2.ts": [
      'import { t1 } from "./t1.js";',
      'import { lib } from "../lib/helper.js";',
      "export const t2 = t1 + lib;",
      "",
    ].join("\n"),
    "renderer/lib/helper.ts": "export const lib = 1;\n",
    "renderer/App.tsx": [
      'import { b } from "./preview/b.js";',
      'import { t2 } from "./topics/t2.js";',
      "export const app = b + t2;",
      "",
    ].join("\n"),
  });

  const summary = summarize(measure(root));

  // preview/editor -> preview はディレクトリ単位では外部辺だが、unit 単位では同じ preview 内の内部辺。
  assert.ok(summary.unitModularity > summary.directoryModularity);
  // 共通基盤 (renderer/lib) と入口 (renderer/App.tsx) を除くと、残る 2 辺はすべて機能内部の辺。
  assert.equal(summary.featureModularity, 0.5);
});

test("自分のディレクトリより、ほかのディレクトリとの import が多いファイルを見つける", (t) => {
  const root = createSourceTree(t, {
    "a/a1.ts": "export const a1 = 1;\n",
    "a/a2.ts": "export const a2 = 1;\n",
    "a/a3.ts":
      'import { a1 } from "./a1.js";\nimport { a2 } from "./a2.js";\nexport const a3 = a1 + a2;\n',
    "b/b1.ts": 'import { b2 } from "./b2.js";\nexport const b1 = b2;\n',
    "b/b2.ts": "export const b2 = 1;\n",
    // misplaced は a のものばかり使う。
    "b/misplaced.ts": [
      'import { a1 } from "../a/a1.js";',
      'import { a2 } from "../a/a2.js";',
      'import { b2 } from "./b2.js";',
      "export const m = a1 + a2 + b2;",
      "",
    ].join("\n"),
  });

  assert.deepEqual(measure(root).filesPulledElsewhere, [
    { path: path.join("b", "misplaced.ts"), ownLinks: 1, otherDirectory: "a", otherLinks: 2 },
  ]);
});

test("フックの呼び出しと型の断定を数える", (t) => {
  const root = createSourceTree(t, {
    "a.tsx": [
      'import { useEffect, useState } from "react";',
      "export function C() {",
      "  const [value] = useState(0);",
      "  useEffect(() => {}, []);",
      "  const x = value as number;",
      "  const y = [1] as const;",
      "  return x + y[0]!;",
      "}",
      "",
    ].join("\n"),
  });

  const file = measure(root).files[0];

  assert.equal(file.hooks.useEffect, 1);
  assert.equal(file.hooks.useState, 1);
  assert.equal(file.looseness.asAssertion, 1);
  assert.equal(file.looseness.nonNullAssertion, 1);
});

test("認知的複雑度の基準は、大文字で始まるコンポーネントを 30、ほかの関数を 15 とする", (t) => {
  // 分岐 1 つにつき 1 ずつ増える関数を、20 と 35 の 2 通り作る。
  const body = (count: number) =>
    Array.from({ length: count }, (_, i) => `  if (a > ${i}) {\n    return ${i};\n  }\n`).join("");
  const root = createSourceTree(t, {
    "a.tsx": [
      `export function SmallView(a: number) {\n${body(20)}  return -1;\n}`,
      `export function LargeView(a: number) {\n${body(35)}  return -1;\n}`,
      `export function helper(a: number) {\n${body(20)}  return -1;\n}`,
      `export class Store {\n  Read(a: number) {\n${body(20)}    return -1;\n  }\n}`,
      "",
    ].join("\n"),
  });

  const summary = summarize(measure(root));

  // helper と、クラスのメソッドの Store.Read はコンポーネントではない。
  assert.equal(summary.cognitive.overThreshold, 2);
  assert.equal(summary.componentCognitive.overThreshold, 1);
});

test("行数の基準は、大文字で始まるコンポーネントを 150、ほかの関数を 50 とする", (t) => {
  const body = (count: number) => "  const a = 1;\n".repeat(count);
  const root = createSourceTree(t, {
    "a.tsx": [
      `export function SmallView() {\n${body(100)}  return null;\n}`,
      `export function LargeView() {\n${body(200)}  return null;\n}`,
      `export function helper() {\n${body(100)}  return null;\n}`,
      "",
    ].join("\n"),
  });

  const summary = summarize(measure(root));

  assert.equal(summary.functionLines.overThreshold, 1);
  assert.equal(summary.functionLines.max, 103);
  assert.equal(summary.componentLines.overThreshold, 1);
  assert.equal(summary.componentLines.max, 203);
});

test("関数の数と複雑度の合計を出す", (t) => {
  const root = createSourceTree(t, {
    "a.ts": [
      "export function f(a: boolean) {",
      "  if (a) {",
      "    return 1;",
      "  }",
      "  return 0;",
      "}",
      "export function g(a: boolean) {",
      "  return a ? 1 : 0;",
      "}",
      "",
    ].join("\n"),
  });

  const summary = summarize(measure(root));

  assert.equal(summary.functions, 2);
  assert.equal(summary.cognitiveTotal, 2);
  assert.equal(summary.cyclomaticTotal, 4);
});

test("React のルールを止めるコメントを数える", (t) => {
  const root = createSourceTree(t, {
    "a.tsx": [
      "export function f() {",
      "  // oxlint-disable-next-line react/set-state-in-effect",
      "  g();",
      "  // eslint-disable-next-line no-console, react/immutability -- 計測のため",
      "  g();",
      "  // oxlint-disable-next-line no-console",
      "  g();",
      "  // react/set-state-in-effect を止めない、ただの説明",
      "  g();",
      "}",
      "function g() {}",
      "",
    ].join("\n"),
  });

  assert.equal(summarize(measure(root)).reactLintDisables, 2);
});

test("構造ルールの TODO に載っている違反を数え、TODO が無ければ 0 とする", (t) => {
  const withTodo = createSourceTree(t, {
    "src/a.ts": "export const a = 1;\n",
    "scripts/quality/structure-todo.json": JSON.stringify({ first: ["x", "y"], second: ["z"] }),
  });
  const withLegacyTodo = createSourceTree(t, {
    "src/a.ts": "export const a = 1;\n",
    "scripts/structure-todo.json": JSON.stringify({ first: ["x", "y"] }),
  });
  const withoutTodo = createSourceTree(t, {
    "src/a.ts": "export const a = 1;\n",
  });

  assert.equal(summarize(measure(path.join(withTodo, "src"))).structureTodos, 3);
  assert.equal(summarize(measure(path.join(withLegacyTodo, "src"))).structureTodos, 2);
  assert.equal(summarize(measure(path.join(withoutTodo, "src"))).structureTodos, 0);
});

test("docs/backlog.md のアイテム数を Now / Next / Later の区別なく数え、ファイルが無ければ 0 とする", (t) => {
  const withBacklog = createSourceTree(t, {
    "src/a.ts": "export const a = 1;\n",
    "docs/backlog.md": [
      "# Backlog",
      "",
      "## Now",
      "",
      "| ID | Type | Area | Item |",
      "|---|---|---|---|",
      "| P1 | polish | A | 1 つ目 |",
      "| F12 | feature | B | 2 つ目 |",
      "",
      "## Next",
      "",
      "| ID | Type | Area | Item |",
      "|---|---|---|---|",
      "| B3 | bug | C | 3 つ目 |",
      "",
      "## Later",
      "",
      "| ID | Type | Area | Item |",
      "|---|---|---|---|",
      "| I4 | investigate | D | 4 つ目 |",
      "",
    ].join("\n"),
  });
  const withoutBacklog = createSourceTree(t, {
    "src/a.ts": "export const a = 1;\n",
  });

  const summary = summarize(measure(path.join(withBacklog, "src")));
  assert.equal(summary.backlogItems, 4);
  assert.equal(toSnapshot(summary).backlogItems, 4);
  assert.equal(summarize(measure(path.join(withoutBacklog, "src"))).backlogItems, 0);
});

test("区切りや正規表現で文字列を組み立てる箇所と読む箇所を、書き方ごとに集める", (t) => {
  const root = createSourceTree(t, {
    "a.ts": [
      "declare const a: string;",
      "declare const b: string;",
      "declare const s: string;",
      "declare function tag(strings: TemplateStringsArray, ...values: string[]): string;",
      "const SEPARATOR = /:/;",
      "export const t1 = `worktree:${a}:${b}`;",
      "export const t2 = String.raw`${a}/${b}`;",
      'export const t3 = a + "." + b;',
      "let t4 = a;",
      't4 += "|";',
      'export const t5 = a.concat("@", b);',
      'export const t6 = [a, b].join("/");',
      's.split(":");',
      's.indexOf("#");',
      's.lastIndexOf(".");',
      's.includes("://");',
      's.replace("-", "_");',
      's.replaceAll("\\0", "");',
      's.startsWith("worktree:");',
      's.endsWith(".md");',
      "s.split(/,/);",
      's.replace(/a/g, "");',
      's.replaceAll(SEPARATOR, "");',
      "s.match(SEPARATOR);",
      "s.matchAll(/b/g);",
      "s.search(/c/);",
      "SEPARATOR.test(s);",
      "/d/.exec(s);",
      "new RegExp(a);",
      // 数えないもの: 単位を付けるだけ、文、タグ付きテンプレート、空白の区切り、記号でない文字列。
      "export const u1 = `${a}h${b}m`;",
      "export const u2 = `${a} and ${b}`;",
      "export const u3 = tag`${a}:${b}`;",
      's.split("\\n");',
      's.indexOf("abc");',
      "",
    ].join("\n"),
  });

  const [file] = measure(root).files;

  assert.deepEqual(
    file.stringFormats.map(({ kind, separator, form }) => [kind, separator, form]),
    [
      ["組み立て", ":", "worktree:{}:{}"],
      ["組み立て", "/", "{}/{}"],
      ["組み立て", ".", "{}.{}"],
      ["組み立て", "|", '+= "|"'],
      ["組み立て", "@", 'concat("@", {})'],
      ["組み立て", "/", 'join("/")'],
      ["分解", ":", 'split(":")'],
      ["分解", "#", 'indexOf("#")'],
      ["分解", ".", 'lastIndexOf(".")'],
      ["分解", "://", 'includes("://")'],
      ["分解", "-", 'replace("-")'],
      ["分解", "\0", 'replaceAll("\\u0000")'],
      ["分解", ":", 'startsWith("worktree:")'],
      ["分解", ".", 'endsWith(".md")'],
      ["分解", "正規表現", "split(/,/)"],
      ["分解", "正規表現", "replace(/a/g)"],
      ["分解", "正規表現", "replaceAll(/:/)"],
      ["分解", "正規表現", "match(/:/)"],
      ["分解", "正規表現", "matchAll(/b/g)"],
      ["分解", "正規表現", "search(/c/)"],
      ["分解", "正規表現", "/:/.test()"],
      ["分解", "正規表現", "/d/.exec()"],
      ["分解", "正規表現", "new RegExp(…)"],
    ],
  );
});

test("区切りで組み立てる・読む箇所と、それがあるファイルを数える", (t) => {
  const root = createSourceTree(t, {
    "a.ts": 'export const f = (a: string, b: string) => `${a}:${b}`.split(":");\n',
    "b.ts": "export const g = (s: string) => /x/.test(s);\n",
    "c.ts": "export const h = 1;\n",
  });

  assert.deepEqual(summarize(measure(root)).stringFormats, {
    builds: 1,
    separatorParses: 1,
    regexParses: 1,
    files: 2,
  });
});

test("関数とコンポーネントそれぞれでコールバック引数・props の数を数える", (t) => {
  const root = createSourceTree(t, {
    "service.ts": [
      "type Notify = () => void;",
      "interface BaseEvents { onStart(): void; }",
      "interface Events extends BaseEvents { onDone: Notify; onFail?: (e: unknown) => void; }",
      "export class Runner {",
      "  constructor(events: Events, fallback: () => void) { void events; void fallback; }",
      "}",
      "export function plain(a: number, b: () => void) { return [a, b]; }",
      "",
    ].join("\n"),
    "View.tsx": [
      'import type { Dispatch, SetStateAction } from "react";',
      "interface ViewProps {",
      "  label: string;",
      "  onA: () => void;",
      "  onB: () => void;",
      "  onC: () => void;",
      "  setOpen: Dispatch<SetStateAction<boolean>>;",
      "}",
      "export function View(props: ViewProps) { return <div>{props.label}</div>; }",
      "",
    ].join("\n"),
  });

  const summary = summarize(measure(root));
  assert.deepEqual(summary.functionCallbacks, { max: 4, p90: 1, overThreshold: 1 });
  assert.deepEqual(summary.componentCallbacks, { max: 4, p90: 4, overThreshold: 1 });
});

test("同じ引数・prop（1 段エイリアス含む）による分岐回数を数え、重複やシャドーイングを避ける", (t) => {
  const root = createSourceTree(t, {
    "Dialog.tsx": [
      'import { useState } from "react";',
      'type Action = { kind: "create" | "rename" | "close" };',
      "export function Dialog({ action }: { action: Action }) {",
      "  const [busy] = useState(false);",
      "  const { kind } = action;",
      '  const isClose = kind === "close";',
      '  const label = kind === "create" || kind === "rename" ? "Edit" : "Close";',
      '  const run = () => { if (isClose && !busy) { return "close"; } return label; };',
      "  const shadowed = (action: { kind: string }) => (action.kind ? 1 : 0);",
      "  return (",
      "    <div>",
      "      {isClose && <span>warn</span>}",
      "      {busy && <span>busy</span>}",
      '      {busy ? "a" : "b"}',
      '      {busy ? "c" : "d"}',
      '      {busy ? "e" : "f"}',
      "      <button onClick={() => { void run(); void shadowed({ kind: 'x' }); }}>",
      '        {action.kind === "create" ? "Create" : "Save"}',
      "      </button>",
      "    </div>",
      "  );",
      "}",
      "",
    ].join("\n"),
    "helper.ts": [
      'export function format(mode: "a" | "b" | "c") {',
      "  let out = '';",
      '  if (mode === "a" || mode === "b") { out += "ab"; }',
      '  if (mode === "c") { out += "c"; }',
      "  return out;",
      "}",
      "",
    ].join("\n"),
  });

  const measured = measure(root);
  const dialogFn = measured.files.find((f) => f.path === "Dialog.tsx")?.functions[0];
  const helperFn = measured.files.find((f) => f.path === "helper.ts")?.functions[0];

  assert.equal(dialogFn?.paramBranches, 4);
  assert.equal(dialogFn?.paramBranchName, "action.kind");
  assert.equal(helperFn?.paramBranches, 2);
  assert.equal(helperFn?.paramBranchName, "mode");

  const summary = summarize(measured);
  assert.deepEqual(summary.paramBranches, { max: 4, p90: 2, overThreshold: 1 });
  const snapshot = toSnapshot(summary);
  assert.equal(snapshot.paramBranchesMax, 4);
  assert.equal(snapshot.paramBranchesOver, 1);
});

test("関数とコンポーネントそれぞれで xxxxId と xxxx / xxxxYyy の同時受け取りを数え、複数形や排他ユニオンは数えない", (t) => {
  const root = createSourceTree(t, {
    "service.ts": [
      "interface Options { worktreeId: string; worktreePath: string; }",
      "interface Extra { worktreeLabel: string; }",
      'type UnionReq = { kind: "existing"; topicId: string } | { kind: "new"; topicName: string };',
      "export function multiParam(worktreeId: string, worktreePath: string) { return [worktreeId, worktreePath]; }",
      "export function entityParam(worktreeId: string, worktree: object) { return [worktreeId, worktree]; }",
      "export function singleObject(options: Options) { return options; }",
      "export function mixedParam(worktreeId: string, extra: Extra) { return [worktreeId, extra]; }",
      "export function destructured({ topicId, topicName }: { topicId: string; topicName: string }) { return [topicId, topicName]; }",
      "export function pluralIds(itemId: string, itemIds: string[]) { return [itemId, itemIds]; }",
      "export function pluralEntity(worktreeId: string, worktrees: object[]) { return [worktreeId, worktrees]; }",
      "export function exclusiveUnion(req: UnionReq) { return req; }",
      "export function plainId(id: string, idLabel: string) { return [id, idLabel]; }",
      "",
    ].join("\n"),
    "Panel.tsx": [
      "interface HeaderProps { worktreeId: string; worktreeBadge: string; }",
      "interface DetailProps { worktreeId: string; worktree: object; }",
      "interface CleanProps { worktreeBadge: string; label: string; }",
      "export function Header({ worktreeId, worktreeBadge }: HeaderProps) { return <div>{worktreeId}{worktreeBadge}</div>; }",
      "export function Detail({ worktreeId, worktree }: DetailProps) { return <div>{worktreeId}{String(worktree)}</div>; }",
      "export function Clean({ worktreeBadge, label }: CleanProps) { return <div>{worktreeBadge}{label}</div>; }",
      "",
    ].join("\n"),
  });

  const measured = measure(root);
  const serviceFns = measured.files.find((f) => f.path === "service.ts")?.functions ?? [];
  const hitNames = serviceFns.filter((fn) => fn.idWithAttributePairs.length > 0).map((fn) => fn.name);
  assert.deepEqual(hitNames, [
    "multiParam",
    "entityParam",
    "singleObject",
    "mixedParam",
    "destructured",
  ]);
  assert.deepEqual(
    serviceFns.find((fn) => fn.name === "entityParam")?.idWithAttributePairs,
    ["worktreeId + worktree"],
  );

  const summary = summarize(measured);
  assert.equal(summary.functionIdWithAttribute, 5);
  assert.equal(summary.componentIdWithAttribute, 2);
  const snapshot = toSnapshot(summary);
  assert.equal(snapshot.functionIdWithAttribute, 5);
  assert.equal(snapshot.componentIdWithAttribute, 2);
});

test("スナップショットの差分は、変化した指標だけ意図つきで整形する", () => {
  const before = { lines: 100, cognitiveOver: 2, reactLintDisables: 3 };
  const after = { lines: 100, cognitiveOver: 3, reactLintDisables: 1 };

  const diffs = diffSnapshots(before, after);
  assert.deepEqual(
    diffs.map((entry) => ({ key: entry.definition.key, delta: entry.delta })),
    [
      { key: "cognitiveOver", delta: 1 },
      { key: "reactLintDisables", delta: -2 },
    ],
  );
  const formatted = formatSnapshotDiff(diffs);
  assert.match(
    formatted,
    /認知的複雑度が 15 を超える関数（React コンポーネント以外）: 2 -> 3 \(\+1\)/,
  );
  assert.match(formatted, /React のルールを止めるコメント: 3 -> 1 \(-2\)/);
  assert.match(formatted, /意図:/);
  assert.doesNotMatch(formatted, /src の行数/);
});

test("独自 lint の TODO ファイルと独自 lint ルール数を新旧どちらの配置でも数える", (t) => {
  const withUnified = createSourceTree(t, {
    "src/a.ts": "export const a = 1;\n",
    "scripts/quality/lint/todo.json": JSON.stringify({ first: { a: "reason", b: "reason" } }),
    "scripts/quality/lint/rules.mjs": [
      "export const lintRules = [",
      '  { id: "rule-a", targets: ["src"] },',
      '  { id: "rule-b", targets: ["src", "scripts"] },',
      '  { id: "rule-c", targets: ["test/e2e"] },',
      "];",
      "",
    ].join("\n"),
  });
  const withLegacy = createSourceTree(t, {
    "src/a.ts": "export const a = 1;\n",
    "scripts/quality/structure-rules.mjs": [
      'export const rules = [{ id: "src-1" }, { id: "src-2" }];',
      "",
    ].join("\n"),
    "scripts/quality/scripts-rules.mjs": [
      'export const scriptsRules = [{ id: "scripts-1" }];',
      "",
    ].join("\n"),
    "scripts/quality/oxlint-plugin-src.mjs": [
      'export default { rules: { "no-in-operator": {} } };',
      "",
    ].join("\n"),
    "scripts/quality/oxlint-plugin-e2e.mjs": [
      'export default { rules: { "no-computed-style": {}, "no-role-selector": {} } };',
      "",
    ].join("\n"),
    "scripts/quality/check-structure.mjs": "export function findSiblingDirectoryCycles() {}\n",
  });

  const unifiedSummary = summarize(measure(path.join(withUnified, "src")));
  assert.equal(unifiedSummary.structureTodos, 2);
  assert.equal(unifiedSummary.lintRules, 3);
  assert.equal(toSnapshot(unifiedSummary).lintRules, 3);

  const legacySummary = summarize(measure(path.join(withLegacy, "src")));
  assert.equal(legacySummary.lintRules, 7);

  const currentSummary = summarize(measure(path.resolve("src"), [path.resolve("test")]));
  assert.equal(currentSummary.lintRules, lintRules.length);
});

test("scripts/quality/metrics/snapshot.json が現在の src と一致している", () => {
  const snapshotPath = path.resolve("scripts/quality/metrics/snapshot.json");
  const expected = JSON.parse(fs.readFileSync(snapshotPath, "utf8"));
  const actual = toSnapshot(summarize(measure(path.resolve("src"), [path.resolve("test")])));
  const diffs = diffSnapshots(expected, actual);

  assert.equal(
    diffs.length,
    0,
    `${formatSnapshotDiff(diffs)}\n\nscripts/quality/metrics/snapshot.json が古くなっています。npm run metrics で更新してください。`,
  );
});
