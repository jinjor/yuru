import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CodeNavigationOrigin } from "../../../../src/shared/code-navigation.ts";
import { CodeNavigation } from "../../../../src/main/services/code-navigation/index.ts";
import type { Errors } from "../../../../src/main/services/errors/index.ts";
import type { Worktrees } from "../../../../src/main/services/worktrees/index.ts";

vi.mock("electron", () => ({ Menu: {} }));

let worktreePath: string;
let codeNavigation: CodeNavigation;
let recordAppWarning: ReturnType<typeof vi.fn>;

beforeEach(() => {
  worktreePath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-code-navigation-")));
  recordAppWarning = vi.fn();
  codeNavigation = new CodeNavigation({
    errors: {
      formatAppError: (error: unknown) => ({ code: "unknown", message: String(error) }),
      recordAppWarning,
    } as unknown as Errors,
    // worktree の ID に、そのままパスを使う。
    worktrees: {
      resolveRoot: (worktreeId: string) => Promise.resolve(worktreeId),
    } as unknown as Worktrees,
  });
});

afterEach(async () => {
  await codeNavigation.stopForShutdown();
  fs.rmSync(worktreePath, { recursive: true, force: true });
});

function writeFiles(files: Record<string, string | object>): void {
  for (const [relativePath, content] of Object.entries(files)) {
    const filePath = path.join(worktreePath, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, typeof content === "string" ? content : JSON.stringify(content));
  }
}

const singleProject = {
  "tsconfig.json": {
    compilerOptions: { strict: true, types: [], module: "esnext", moduleResolution: "bundler", jsx: "preserve" },
    include: ["src"],
  },
};

// code の中の ¦ の位置を起点にする。¦ を除いたものが、画面に出している本文になる。
function at(relativePath: string, code: string): CodeNavigationOrigin {
  const offset = code.indexOf("¦");
  const before = code.slice(0, offset).split("\n");
  const content = code.slice(0, offset) + code.slice(offset + 1);
  const column = before[before.length - 1].length;
  const symbolName =
    /[\w$./@-]*$/.exec(content.slice(0, offset))?.[0] +
    (/^[\w$./@-]*/.exec(content.slice(offset))?.[0] ?? "");
  return { path: relativePath, content, lineNumber: before.length, utf16Column: column, symbolName };
}

// ディスクにあるファイルの、marker の直後の識別子を起点にする。
function onDisk(relativePath: string, marker: string): CodeNavigationOrigin {
  const content = fs.readFileSync(path.join(worktreePath, relativePath), "utf-8");
  return at(relativePath, content.replace(marker, `${marker}¦`));
}

async function define(origin: CodeNavigationOrigin): Promise<string | null> {
  const location = await codeNavigation.findDefinition(worktreePath, origin);
  return location && `${location.path}:${location.lineNumber}`;
}

async function refer(
  origin: CodeNavigationOrigin,
): Promise<{ references: string[]; truncated: boolean }> {
  const result = await codeNavigation.findReferences(worktreePath, origin);
  assert.ok(result.ok, JSON.stringify(result));
  const references = result.data.files.flatMap((file) =>
    file.matches.map(
      ({ lineNumber, line, ranges }) =>
        `${file.path}:${lineNumber} ${line.slice(ranges[0].start, ranges[0].end)}`,
    ),
  );
  assert.equal(result.data.referenceCount, references.length);
  return { references, truncated: result.data.truncated };
}

function languageServerPids(): number[] {
  const output = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf-8" });
  return output
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter(([, ppid, ...command]) => ppid === String(process.pid) && command.includes("--lsp"))
    .map(([pid]) => Number(pid));
}

test("いろいろな取り込み方をした識別子から定義へ移る", async () => {
  writeFiles({
    ...singleProject,
    "src/lib.ts": [
      "export const foo = 1;",
      "export default function main() {}",
      "export class Counter {",
      "  value = 0;",
      "  add() { return this.value; }",
      "}",
      "export function over(a: string): void;",
      "export function over(a: number): void;",
      "export function over(_a: unknown): void {}",
      "export interface Split { a: 1 }",
      "export interface Split { b: 1 }",
    ].join("\n"),
    "src/barrel.ts": 'export { foo as renamed } from "./lib";\nexport * from "./lib";\n',
    "src/Button.tsx": "export function Button() { return null; }\n",
    "src/use.tsx": [
      'import main, * as ns from "./lib";',
      'import { renamed, Counter, over, type Split } from "./barrel";',
      'import { foo as other } from "./lib";',
      'import { Button } from "./Button";',
      'import { foo } from "./lib";',
      "const counter: Counter = new Counter();",
      "main(); ns.foo; renamed; other; counter.add(); counter.value;",
      "const split: Split | null = null; over(1); const o = { foo };",
      "const el = <Button />; const 日本語 = 1; /* 絵文字😀 */ foo;",
      "\tfoo;",
    ].join("\n"),
  });
  const use = (marker: string) => define(onDisk("src/use.tsx", marker));

  expect({
    default: await use("\nmai"),
    namespace: await use("ns.f"),
    reExportAs: await use("ns.foo; r"),
    alias: await use("renamed; o"),
    type: await use("counter: C"),
    method: await use("counter.a"),
    property: await use("counter.v"),
    interface: await use("split: S"),
    overload: await use("null; o"),
    shorthand: await use("o = { f"),
    jsx: await use("<B"),
    multibyte: await use("*/ f"),
    tab: await use("\n\tf"),
    importPath: await use('Button } from "./B'),
  }).toEqual({
    default: "src/lib.ts:2",
    namespace: "src/lib.ts:1",
    reExportAs: "src/lib.ts:1",
    alias: "src/lib.ts:1",
    type: "src/lib.ts:3",
    method: "src/lib.ts:5",
    property: "src/lib.ts:4",
    interface: "src/lib.ts:10",
    overload: "src/lib.ts:7",
    shorthand: "src/lib.ts:1",
    jsx: "src/Button.tsx:1",
    multibyte: "src/lib.ts:1",
    tab: "src/lib.ts:1",
    importPath: "src/Button.tsx:1",
  });
  expect(recordAppWarning).not.toHaveBeenCalled();
});

test("定義そのもの・見つからないもの・node_modules や worktree 外の定義からは移らない", async () => {
  const outsideDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-outside-")));
  try {
    const outsideFile = path.join(outsideDir, "secret.ts");
    fs.writeFileSync(outsideFile, "export const secret = 1;\n");
    writeFiles({
      ...singleProject,
      "node_modules/dep/package.json": { name: "dep", types: "index.d.ts" },
      "node_modules/dep/index.d.ts": "export declare const dep: number;\n",
      "src/a.ts": [
        'import { dep } from "dep";',
        'import { secret } from "./linked";',
        "const own = dep;",
        "own; secret; [].map; missing;",
        "function over(a: string): void;",
        "function over(a: number): void;",
        "function over(_a: unknown): void {}",
        "interface Split { a: 1 }",
        "interface Split { b: 1 }",
        "",
      ].join("\n"),
    });
    fs.symlinkSync(outsideFile, path.join(worktreePath, "src/linked.ts"));

    const aCode = fs.readFileSync(path.join(worktreePath, "src/a.ts"), "utf-8");
    assert.equal(await define(onDisk("src/a.ts", "const o")), null);
    assert.equal(await define(onDisk("src/a.ts", "own = d")), null);
    assert.equal(await define(onDisk("src/a.ts", "own; s")), null);
    assert.equal(await define(onDisk("src/a.ts", "[].m")), null);
    assert.equal(await define(onDisk("src/a.ts", " miss")), null);
    assert.equal(
      await define(at("src/a.ts", aCode.replace("function over(a: string)", "function o¦ver(a: string)"))),
      null,
    );
    assert.equal(
      await define(at("src/a.ts", aCode.replace("function over(a: number)", "function o¦ver(a: number)"))),
      null,
    );
    assert.equal(
      await define(
        at("src/a.ts", aCode.replace("function over(_a: unknown)", "function o¦ver(_a: unknown)")),
      ),
      null,
    );
    assert.equal(
      await define(at("src/a.ts", aCode.replace("interface Split { a", "interface S¦plit { a"))),
      null,
    );
    assert.equal(
      await define(at("src/a.ts", aCode.replace("interface Split { b", "interface S¦plit { b"))),
      null,
    );
    assert.equal(await define(onDisk("src/a.ts", "\no")), "src/a.ts:3");
  } finally {
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test("ディスクと違う本文を渡すと、その本文の位置から探し、ほかのファイルは作業ツリーを見る", async () => {
  writeFiles({
    ...singleProject,
    "src/lib.ts": "\n\nexport const foo = 1;\n",
    "src/a.ts": "// 作業ツリーでは空\n",
  });

  assert.equal(
    await define(at("src/a.ts", 'import { foo } from "./lib";\nfo¦o;\n')),
    "src/lib.ts:3",
  );
  assert.deepEqual(
    (await refer(at("src/a.ts", 'import { foo } from "./lib";\n\nfo¦o;\n'))).references,
    ["src/a.ts:3 foo"],
  );
  // 前の問い合わせで渡した本文は、次には残らない。
  assert.deepEqual((await refer(onDisk("src/lib.ts", "const f"))).references, []);
});

test("参照は宣言を除き、1 件ごとに位置を返す", async () => {
  writeFiles({
    ...singleProject,
    "src/lib.ts": "export function foo(n: number) { return n; }\nfoo(foo(1));\n",
    "src/use.ts": 'import { foo } from "./lib";\nconst 絵 = "😀"; foo(2);\n',
  });

  const expected = ["src/lib.ts:2 foo", "src/lib.ts:2 foo", "src/use.ts:2 foo"];
  assert.deepEqual(await refer(onDisk("src/lib.ts", "function f")), {
    references: expected,
    truncated: false,
  });
  // 使っている箇所からでも同じ結果になる。
  assert.deepEqual((await refer(onDisk("src/use.ts", "; f"))).references, expected);
});

test("同じパッケージの別の tsconfig.json からの参照も見つける", async () => {
  writeFiles({
    "package.json": { name: "app" },
    "tsconfig.json": { compilerOptions: { types: [] }, include: ["src/main"] },
    "src/main/index.ts": 'import type { Shared } from "../shared/types";\nlet a: Shared;\n',
    "src/shared/types.ts": "export interface Shared { value: number }\n",
    "src/renderer/tsconfig.json": { compilerOptions: { types: [] }, include: [".", "../shared"] },
    "src/renderer/app.ts": 'import type { Shared } from "../shared/types";\nlet b: Shared;\nb.value;\n',
  });

  assert.deepEqual((await refer(onDisk("src/shared/types.ts", "interface S"))).references, [
    "src/main/index.ts:2 Shared",
    "src/renderer/app.ts:2 Shared",
  ]);
  assert.deepEqual((await refer(onDisk("src/main/index.ts", "a: S"))).references, [
    "src/main/index.ts:2 Shared",
    "src/renderer/app.ts:2 Shared",
  ]);
  assert.equal(await define(onDisk("src/renderer/app.ts", "b.v")), "src/shared/types.ts:1");
});

// packages/<name> を、ルートの tsconfig.json の references でまとめた pnpm のモノレポ。
function writeMonorepo(
  packages: Record<string, { dependencies?: string[]; files: Record<string, string> }>,
): void {
  const names = Object.keys(packages);
  writeFiles({
    "package.json": { name: "root", private: true },
    "pnpm-workspace.yaml": "packages: [packages/*]\n",
    "tsconfig.json": `{
      // コメントと末尾のカンマ
      "files": [],
      "references": [${names.map((name) => `{ "path": "./packages/${name}" },`).join("\n")}],
    }`,
    "tsconfig.base.json": {
      compilerOptions: { composite: true, module: "nodenext", target: "es2022", types: [] },
    },
  });
  for (const [name, { dependencies = [], files }] of Object.entries(packages)) {
    writeFiles({
      [`packages/${name}/package.json`]: {
        name: `@m/${name}`,
        type: "module",
        exports: { "./*": { types: "./dist/*.d.ts" }, ".": { types: "./dist/index.d.ts" } },
        dependencies: Object.fromEntries(dependencies.map((entry) => [`@m/${entry}`, "workspace:*"])),
      },
      [`packages/${name}/tsconfig.json`]: {
        extends: "../../tsconfig.base.json",
        compilerOptions: { rootDir: "src", outDir: "dist" },
        include: ["src"],
        references: dependencies.map((entry) => ({ path: `../${entry}` })),
      },
      ...Object.fromEntries(
        Object.entries(files).map(([file, content]) => [`packages/${name}/src/${file}`, content]),
      ),
    });
    for (const dependency of dependencies) {
      const linkPath = path.join(worktreePath, `packages/${name}/node_modules/@m/${dependency}`);
      fs.mkdirSync(path.dirname(linkPath), { recursive: true });
      fs.symlinkSync(`../../../${dependency}`, linkPath);
    }
  }
}

test("Project References のモノレポで、別名や default export をたどって参照を見つける", async () => {
  writeMonorepo({
    core: {
      files: {
        "index.ts": "export function foo() {}\nfoo();\n",
        "def.ts": "export default function makeDef() {}\n",
      },
    },
    direct: { dependencies: ["core"], files: { "index.ts": 'import { foo } from "@m/core";\nfoo();\n' } },
    renames: { dependencies: ["core"], files: { "index.ts": 'export { foo as bar } from "@m/core";\n' } },
    aliased: { dependencies: ["renames"], files: { "index.ts": 'import { bar } from "@m/renames";\nbar();\n' } },
    defaults: { dependencies: ["core"], files: { "index.ts": 'import Def from "@m/core/def";\nDef();\n' } },
    unrelated: { files: { "index.ts": "export function foo() {}\nfoo();\n" } },
  });

  const expected = [
    "packages/aliased/src/index.ts:2 bar",
    "packages/core/src/index.ts:2 foo",
    "packages/direct/src/index.ts:2 foo",
    "packages/renames/src/index.ts:1 foo",
  ];
  assert.deepEqual(await refer(onDisk("packages/core/src/index.ts", "function f")), {
    references: expected,
    truncated: false,
  });
  assert.deepEqual(
    (await refer(onDisk("packages/aliased/src/index.ts", "\nb"))).references,
    expected,
  );
  assert.deepEqual((await refer(onDisk("packages/core/src/def.ts", "function m"))).references, [
    "packages/defaults/src/index.ts:2 Def",
  ]);
  assert.equal(
    await define(onDisk("packages/aliased/src/index.ts", "\nb")),
    "packages/core/src/index.ts:1",
  );
});

test("モノレポで package.json に依存を書かない相対 import の参照も落とさない", async () => {
  writeFiles({
    "package.json": { name: "root", private: true },
    "packages/shared/package.json": { name: "@m/shared" },
    "packages/shared/tsconfig.json": {
      compilerOptions: { types: [], module: "esnext", moduleResolution: "bundler" },
    },
    "packages/shared/index.ts": "export function helper() { return 1; }\n",
    "scripts/check.ts": 'import { helper } from "../packages/shared/index";\nhelper();\n',
  });

  assert.deepEqual((await refer(onDisk("packages/shared/index.ts", "function h"))).references, [
    "scripts/check.ts:2 helper",
  ]);
});

test("import のパスからは、そのモジュールを取り込んでいる箇所を探す", async () => {
  writeFiles({
    ...singleProject,
    "src/lib/index.ts": "export const foo = 1;\n",
    "src/a.ts": 'import { foo } from "./lib";\nfoo;\n',
    "src/b.ts": 'export * from "./lib/index";\n',
  });

  assert.deepEqual((await refer(onDisk("src/a.ts", 'from "./l'))).references, [
    "src/a.ts:1 ./lib",
    "src/b.ts:1 ./lib/index",
  ]);
});

test("外で変わったファイルを、次の問い合わせに反映する", async () => {
  writeFiles({
    ...singleProject,
    "src/lib.ts": "export const foo = 1;\n",
    "src/a.ts": 'import { foo } from "./lib";\nfoo;\n',
  });
  const origin = onDisk("src/a.ts", "\nf");
  assert.equal(await define(origin), "src/lib.ts:1");

  // 別のファイルに書いてから置き換える。
  writeFiles({ "src/lib.tmp": "\n\nexport const foo = 1;\n" });
  fs.renameSync(path.join(worktreePath, "src/lib.tmp"), path.join(worktreePath, "src/lib.ts"));
  await expect.poll(() => define(origin)).toBe("src/lib.ts:3");

  // ディレクトリごと足す。
  writeFiles({ "added/deep/b.ts": 'import { foo } from "../../lib";\nfoo;\n' });
  fs.renameSync(path.join(worktreePath, "added"), path.join(worktreePath, "src/added"));
  await expect
    .poll(async () => (await refer(origin)).references)
    .toEqual(["src/a.ts:2 foo", "src/added/deep/b.ts:2 foo"]);

  fs.rmSync(path.join(worktreePath, "src/added"), { recursive: true });
  await expect.poll(async () => (await refer(origin)).references).toEqual(["src/a.ts:2 foo"]);
});

test("別の worktree を解析すると、前の解析サーバーは終わる", async () => {
  writeFiles({
    "one/tsconfig.json": "{}",
    "one/a.ts": "const foo = 1;\nfoo;\n",
    "two/tsconfig.json": "{}",
    "two/a.ts": "const foo = 1;\n\nfoo;\n",
  });
  const inWorktree = async (name: string) => {
    const root = path.join(worktreePath, name);
    const content = fs.readFileSync(path.join(root, "a.ts"), "utf-8");
    const line = content.split("\n").lastIndexOf("foo;") + 1;
    return await codeNavigation.findDefinition(root, { path: "a.ts", content, lineNumber: line, utf16Column: 1, symbolName: "foo" });
  };

  assert.deepEqual(await inWorktree("one"), { path: "a.ts", lineNumber: 1 });
  const [firstPid] = languageServerPids();
  assert.deepEqual(await inWorktree("two"), { path: "a.ts", lineNumber: 1 });
  await expect.poll(() => languageServerPids().length).toBe(1);
  assert.notEqual(languageServerPids()[0], firstPid);
  await inWorktree("two");
  assert.equal(languageServerPids().length, 1);
});

test("続けて頼むと前の問い合わせは譲り、落ちた解析サーバーは次の問い合わせで起動し直す", async () => {
  writeFiles({ ...singleProject, "src/a.ts": "export const foo = 1;\nfoo;\n" });
  const origin = onDisk("src/a.ts", "\nf");

  const superseded = codeNavigation.findReferences(worktreePath, origin);
  const latest = codeNavigation.findReferences(worktreePath, origin);
  assert.deepEqual(await superseded, { ok: false, error: { kind: "interrupted" } });
  assert.ok((await latest).ok);

  const [pid] = languageServerPids();
  process.kill(pid, "SIGKILL");
  await expect.poll(() => define(origin)).toBe("src/a.ts:1");
  assert.notEqual(languageServerPids()[0], pid);

  await codeNavigation.stopForShutdown();
  assert.deepEqual(languageServerPids(), []);
  assert.equal(await define(origin), null);
  assert.deepEqual(languageServerPids(), []);
});

test("使わないまま時間が過ぎると解析サーバーを止め、外の変更ではその時間を延ばさない", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    writeFiles({ ...singleProject, "src/a.ts": "export const foo = 1;\nfoo;\n" });
    const origin = onDisk("src/a.ts", "\nf");
    assert.equal(await define(origin), "src/a.ts:1");
    vi.advanceTimersByTime(4 * 60_000);
    writeFiles({ "src/b.ts": "export {};\n" });
    assert.equal(languageServerPids().length, 1);
    vi.advanceTimersByTime(60_000);
  } finally {
    vi.useRealTimers();
  }
  await expect.poll(() => languageServerPids()).toEqual([]);
});
