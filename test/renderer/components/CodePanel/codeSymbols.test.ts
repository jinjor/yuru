import assert from "node:assert/strict";
import { test } from "vitest";

import { isCodeNavigationPath } from "../../../../src/renderer/components/CodePanel/codeSymbols.ts";
import { tokenizeCode } from "../../../../src/renderer/components/CodePanel/highlight.ts";

// 行ごとに、起点にできる文字列を並べる。
async function listSymbols(code: string, filePath = "a.tsx", fileSize = 100): Promise<string[][]> {
  const lines = code.split("\n");
  const tokenized = await tokenizeCode(code, filePath, fileSize);
  return tokenized.map(({ symbols }, index) =>
    (symbols ?? []).map(({ start, end }) => lines[index].slice(start, end)),
  );
}

test("識別子を起点にし、キーワード・文字列・コメント・組み込みの型は除く", async () => {
  const code = [
    'const 値 = foo("bar", 1e5, null); // baz',
    "class A<T> extends B { #p = this.q; m(x: string): Promise<T> { return x as never; } }",
    "`text ${inner} text`;",
    "ns.foo?.bar;",
    "const { a: b, ...rest } = { shorthand, key: 1 };",
    "type T = typeof v; enum E { X }",
  ].join("\n");

  assert.deepEqual(await listSymbols(code), [
    ["値", "foo"],
    ["A", "T", "B", "p", "q", "m", "x", "Promise", "T", "x"],
    ["inner"],
    ["ns", "foo", "bar"],
    ["a", "b", "rest", "shorthand", "key"],
    ["T", "v", "E", "X"],
  ]);
});

test("import と export のパスは、引用符を除いた全体を起点にする", async () => {
  const code = [
    'import main, { type a as b } from "./foo-bar";',
    'import "./side";',
    'export * from "../x/y";',
    'export { c } from "pkg";',
    'const lazy = import("./lazy");',
    'const cjs = require("./cjs");',
    'type Dyn = import("./dyn").Foo;',
    'const ignored = notImport("./nope");',
    'export const d = "./not-a-path";',
    'export default "./neither";',
  ].join("\n");

  assert.deepEqual(await listSymbols(code), [
    ["main", "a", "b", "./foo-bar"],
    ["./side"],
    ["../x/y"],
    ["c", "pkg"],
    ["lazy", "./lazy"],
    ["cjs", "require", "./cjs"],
    ["Dyn", "./dyn", "Foo"],
    ["ignored", "notImport"],
    ["d"],
    [],
  ]);
});

test("JSX の要素と属性を起点にし、中の文章は除く", async () => {
  assert.deepEqual(await listSymbols("const e = <Foo.Bar on={go}>some text {value}</Foo.Bar>;"), [
    ["e", "Foo", "Bar", "on", "go", "value", "Foo", "Bar"],
  ]);
});

test("大きくて色分けしないファイルでは、識別子の形の語をすべて起点にする", async () => {
  assert.deepEqual(await listSymbols("const foo = 1e5 + a1;", "a.ts", 1_000_000), [
    ["const", "foo", "a1"],
  ]);
});

test("TypeScript のファイルだけを対象にする", async () => {
  const targets = ["a.ts", "a.tsx", "a.mts", "a.CTS", "a.d.ts", "dir.ts/a.js", "a.json", "ts"];
  assert.deepEqual(targets.filter(isCodeNavigationPath), [
    "a.ts",
    "a.tsx",
    "a.mts",
    "a.CTS",
    "a.d.ts",
  ]);
  const [line] = await tokenizeCode("const a = 1;", "a.js", 10);
  assert.equal(line.symbols, undefined);
});
