import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "vitest";
import { checkTargetRules, rules } from "../../scripts/quality/lint/check.mjs";
import { compareWithTodo, loadProject, toTodo } from "../../scripts/quality/lint/project.mjs";
import { lintRules } from "../../scripts/quality/lint/rules.mjs";

const checkLintScript = path.resolve("scripts/quality/lint/check.mjs");

function createSourceTree(t: TestContext, files: Record<string, string>): string {
  const rootDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-rules-"));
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

function violationsOf(
  rootDirectory: string,
  ruleId: string,
  target: string = "src",
): string[] {
  const result = checkTargetRules(loadProject(rootDirectory), target).find(
    ({ rule }) => rule.id === ruleId,
  );
  assert.ok(result);
  return result.violations;
}

test("main・renderer・preload の間の import を違反にし、shared への import は許す", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts": "export const a = 1;\n",
    "shared/s.ts": "export const s = 1;\n",
    "renderer/r.ts":
      'import { a } from "../main/a.js";\nimport { s } from "../shared/s.js";\nexport const r = a + s;\n',
  });

  assert.deepEqual(violationsOf(root, "process-boundary"), ["renderer/r.ts: imports main/a.ts"]);
});

test("shared から shared の外やモジュールへの import を違反にし、スキーマのライブラリは許す", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts": "export const a = 1;\n",
    "shared/s.ts":
      'import fs from "node:fs";\nimport Type from "typebox";\nimport { a } from "../main/a.js";\nimport { t } from "./t.js";\nexport const s = [fs, a, t, Type.String()];\n',
    "shared/t.ts": "export const t = 1;\n",
  });

  assert.deepEqual(violationsOf(root, "shared-isolation"), [
    "shared/s.ts: imports main/a.ts",
    "shared/s.ts: imports node:fs",
  ]);
});

test("shared の関数とクラスを違反にし、型と定数は許す", (t) => {
  const root = createSourceTree(t, {
    "shared/ok.ts":
      'export const IDS = ["a", "b"] as const;\nexport type Id = (typeof IDS)[number];\n',
    "shared/ng.ts": "export const isA = (id: string) => id === 'a';\n",
  });

  assert.deepEqual(violationsOf(root, "shared-no-functions"), ["shared/ng.ts: defines a function"]);
});

test("shared で引数の省略と undefined を違反にし、DTO の optional プロパティ・null・void は許す", (t) => {
  const root = createSourceTree(t, {
    "shared/ok.ts": [
      'import Type from "typebox";',
      "export interface Item { detail?: string; value: string | null; }",
      "export const args = Type.Tuple([Type.String(), Type.Union([Type.String(), Type.Null()])]);",
      "export const result = Type.Unsafe<void>({});",
      "",
    ].join("\n"),
    "shared/ng.ts": [
      'import Type from "typebox";',
      "export interface Bad { value: string | undefined; }",
      "export type TupleBad = [string, number?];",
      "export type NamedTupleBad = [id: string, scope?: string];",
      "export const optionalArgs = Type.Tuple([Type.String(), Type.Optional(Type.Union([Type.String(), Type.Undefined()]))], { minItems: 1 });",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "shared-no-optional-args-or-undefined"), [
    "shared/ng.ts: uses Type.Optional",
    "shared/ng.ts: uses Type.Undefined",
    "shared/ng.ts: uses an optional tuple element",
    "shared/ng.ts: uses minItems in Type.Tuple",
    "shared/ng.ts: uses undefined in a type",
  ]);
});

test("preload で ipcRenderer に IPC 名を直接渡すと違反にする", (t) => {
  const root = createSourceTree(t, {
    "preload/index.ts": [
      'import { ipcRenderer } from "electron";',
      "export const bridge = { invoke: (name: string) => ipcRenderer.invoke(name) };",
      'export const getRepos = () => ipcRenderer.invoke("repos:list");',
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "generic-preload"), [
    'preload/index.ts: passes "repos:list" to ipcRenderer',
  ]);
});

test("renderer で window.yuru に触れるのは utils/ipc.ts だけ", (t) => {
  const root = createSourceTree(t, {
    "renderer/lib/ipc.ts": "export const invoke = (name: string) => window.yuru.invoke(name);\n",
    "renderer/App.tsx": 'export const repos = () => window.yuru.invoke("repos:list");\n',
  });

  assert.deepEqual(violationsOf(root, "renderer-ipc-entry"), [
    "renderer/App.tsx: touches window.yuru",
  ]);
});

test("service の外からは index.ts だけを、その入口 (Handlers) は main/index.ts からだけ import できる", (t) => {
  const root = createSourceTree(t, {
    "main/services/bookmarks/index.ts":
      'export { list } from "./bookmarks.js";\nexport { bookmarkHandlers } from "./handlers.js";\n',
    "main/services/bookmarks/bookmarks.ts": "export const list = 1;\n",
    "main/services/bookmarks/handlers.ts":
      'import { list } from "./bookmarks.js";\nexport const bookmarkHandlers = list;\n',
    "main/services/github/github.ts":
      'import { list, bookmarkHandlers } from "../bookmarks/index.js";\nimport { list as raw } from "../bookmarks/bookmarks.js";\nexport const g = [list, bookmarkHandlers, raw];\n',
    "main/index.ts":
      'import { bookmarkHandlers } from "./services/bookmarks/index.js";\nexport const table = bookmarkHandlers;\n',
    "main/menu.ts":
      'import { bookmarkHandlers } from "./services/bookmarks/index.js";\nexport const menu = bookmarkHandlers;\n',
  });

  assert.deepEqual(violationsOf(root, "service-entry"), [
    "main/menu.ts: imports bookmarkHandlers from main/services/bookmarks/index.ts",
    "main/services/github/github.ts: imports bookmarkHandlers from main/services/bookmarks/index.ts",
    "main/services/github/github.ts: imports main/services/bookmarks/bookmarks.ts",
  ]);
});

test("service の index.ts が出す値は、クラスと定数と入口 (Handlers・Channels) だけ", (t) => {
  const root = createSourceTree(t, {
    "main/services/a/a.ts": [
      "export class A {}",
      "export const LIMIT = 1;",
      "export const helper = () => 1;",
      "export function parse() {}",
      "export type Item = { id: string };",
    ].join("\n"),
    "main/services/a/handlers.ts": "export function aHandlers() {}\n",
    "main/services/a/index.ts": [
      'export { A, LIMIT, helper, parse, type Item } from "./a.js";',
      'export { aHandlers } from "./handlers.js";',
      "export function local() {}",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "service-exports"), [
    "main/services/a/index.ts: exports helper, which is not a class or a constant",
    "main/services/a/index.ts: exports local, which is not a class or a constant",
    "main/services/a/index.ts: exports parse, which is not a class or a constant",
  ]);
});

test("service の handlers.ts と channels.ts は、その service の中と shared と購読の型だけを import できる", (t) => {
  const root = createSourceTree(t, {
    "shared/ipc.ts": "export type IpcHandler = () => void;\n",
    "main/infra/live.ts": "export type ChannelSource = { load(): void };\n",
    "main/infra/exec.ts": "export const exec = 1;\n",
    "main/services/errors/index.ts": "export const errors = 1;\n",
    "main/services/review/review.ts": "export const review = 1;\n",
    "main/services/review/handlers.ts": [
      'import type { IpcHandler } from "../../../shared/ipc.js";',
      'import { review } from "./review.js";',
      'import { errors } from "../errors/index.js";',
      'import { exec } from "../../infra/exec.js";',
      'import { shell } from "electron";',
      "export const reviewHandlers = [review, errors, exec, shell] as unknown as IpcHandler;",
      "",
    ].join("\n"),
    "main/services/review/channels.ts": [
      'import type { ChannelSource } from "../../infra/live.js";',
      'import { review } from "./review.js";',
      "export const reviewChannels = review as unknown as ChannelSource;",
      "",
    ].join("\n"),
    "main/services/review/store.ts":
      'import { errors } from "../errors/index.js";\nexport const s = errors;\n',
  });

  assert.deepEqual(violationsOf(root, "entry-own-service"), [
    "main/services/review/handlers.ts: imports electron",
    "main/services/review/handlers.ts: imports main/infra/exec.ts",
    "main/services/review/handlers.ts: imports main/services/errors/index.ts",
  ]);
});

test("agent のフォルダは、ほかの agent のフォルダを import できない", (t) => {
  const root = createSourceTree(t, {
    "main/services/agents/index.ts": 'export { r } from "./registry.js";\n',
    "main/services/agents/claude/index.ts": "export const claude = 1;\n",
    "main/services/agents/claude/paths.ts":
      'import { claude } from "./index.js";\nexport const p = claude;\n',
    "main/services/agents/registry.ts":
      'import { claude } from "./claude/index.js";\nexport const r = claude;\n',
    "main/services/agents/codex/index.ts":
      'import { claude } from "../claude/index.js";\nexport const c = claude;\n',
  });

  assert.deepEqual(violationsOf(root, "agent-encapsulation"), [
    "main/services/agents/codex/index.ts: imports main/services/agents/claude/index.ts",
  ]);
});

test("renderer/lib から renderer のほかのディレクトリや service 固有の shared への import を違反にし、共通 shared は許す", (t) => {
  const root = createSourceTree(t, {
    "renderer/lib/Button.tsx": [
      'import { label } from "../worktrees/label.js";',
      'import type { Change } from "../../shared/changes.js";',
      'import type { Ok } from "../../shared/result.js";',
      "export const b = [label] as unknown as [Change, Ok];",
      "",
    ].join("\n"),
    "renderer/lib/format.ts": "export const f = 1;\n",
    "renderer/worktrees/label.ts":
      'import { f } from "../lib/format.js";\nexport const label = f;\n',
    "shared/changes.ts": "export type Change = number;\n",
    "shared/result.ts": "export type Ok = number;\n",
  });

  assert.deepEqual(violationsOf(root, "infra-isolation"), [
    "renderer/lib/Button.tsx: imports renderer/worktrees/label.ts",
    "renderer/lib/Button.tsx: imports shared/changes.ts",
  ]);
});

test("main/infra から main のほかのディレクトリや service 固有の shared への import を違反にし、共通 shared は許す", (t) => {
  const root = createSourceTree(t, {
    "main/infra/fs.ts": "export const read = 1;\n",
    "main/infra/git/diff.ts": [
      'import { read } from "../fs.js";',
      'import { id } from "../../worktree-identity.js";',
      'import type { X } from "../../../shared/changes.js";',
      'import type { W } from "../../../shared/web/mobile-terminals.js";',
      'import type { Ok } from "../../../shared/result.js";',
      "export const d = [read, id] as unknown as [X, W, Ok];",
      "",
    ].join("\n"),
    "main/worktree-identity.ts": "export const id = 1;\n",
    "shared/changes.ts": "export type X = number;\n",
    "shared/web/mobile-terminals.ts": "export type W = number;\n",
    "shared/result.ts": "export type Ok = number;\n",
  });

  assert.deepEqual(violationsOf(root, "infra-isolation"), [
    "main/infra/git/diff.ts: imports main/worktree-identity.ts",
    "main/infra/git/diff.ts: imports shared/changes.ts",
    "main/infra/git/diff.ts: imports shared/web/mobile-terminals.ts",
  ]);
});

test("handleProtocol の scheme は、service の中で yuru-<service>- で始める", (t) => {
  const root = createSourceTree(t, {
    "main/infra/electron/protocol.ts":
      "export function handleProtocol(scheme: string, respond: () => Response) {}\n",
    "main/services/preview/schemes.ts":
      'export const HTML_SCHEME = "yuru-preview-html";\nexport const PDF_SCHEME = "yuru-pdf";\n',
    "main/services/preview/preview.ts": [
      'import { handleProtocol } from "../../infra/electron/protocol.js";',
      'import { HTML_SCHEME, PDF_SCHEME } from "./schemes.js";',
      'const LOCAL_SCHEME = "yuru-preview-local";',
      "handleProtocol(HTML_SCHEME, () => new Response());",
      "handleProtocol(PDF_SCHEME, () => new Response());",
      "handleProtocol(LOCAL_SCHEME, () => new Response());",
      "handleProtocol(`yuru-preview-${1}`, () => new Response());",
    ].join("\n"),
    "main/index.ts":
      'import { handleProtocol } from "./infra/electron/protocol.js";\nhandleProtocol("yuru-index-a", () => new Response());\n',
  });

  assert.deepEqual(violationsOf(root, "protocol-schemes"), [
    "main/index.ts: handles a protocol outside a service",
    "main/services/preview/preview.ts: handles a protocol whose scheme is not a string constant",
    "main/services/preview/preview.ts: handles the scheme yuru-pdf",
  ]);
});

test("electron・child_process・node-pty・@vscode/ripgrep を決まった場所の外で import すると違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/index.ts": 'import { app } from "electron";\nexport const i = app;\n',
    "main/infra/exec.ts": 'import { spawn } from "node:child_process";\nexport const e = spawn;\n',
    "main/infra/terminal/pty-terminal.ts":
      'import * as pty from "node-pty";\nexport const p = pty;\n',
    "main/infra/ripgrep.ts":
      'import { spawn } from "child_process";\nexport const rg = () => import("@vscode/ripgrep");\nexport const r = spawn;\n',
    "main/infra/electron/window.ts": 'import { app } from "electron";\nexport const w = app;\n',
    "main/infra/fs.ts": 'import { app } from "electron";\nexport const f = app;\n',
    "main/service.ts":
      'import { app } from "electron";\nimport { spawn } from "child_process";\nimport * as pty from "node-pty";\nexport const rg = () => import("@vscode/ripgrep");\nexport const s = [app, spawn, pty];\n',
  });

  assert.deepEqual(violationsOf(root, "runtime-modules"), [
    "main/infra/fs.ts: imports electron",
    "main/infra/ripgrep.ts: imports child_process",
    "main/service.ts: imports @vscode/ripgrep",
    "main/service.ts: imports child_process",
    "main/service.ts: imports electron",
    "main/service.ts: imports node-pty",
  ]);
});

test("外部ライブラリは決まったフォルダの中だけで import し、未登録の外部パッケージは違反にする", (t) => {
  const root = createSourceTree(t, {
    "renderer/components/TerminalHost/TerminalHost.tsx": [
      'import "@xterm/xterm/css/xterm.css";',
      'import { Terminal } from "@xterm/xterm";',
      'import { FitAddon } from "@xterm/addon-fit";',
      'import { useState } from "react";',
      'import { createRoot } from "react-dom/client";',
      'import { Search } from "lucide-react";',
      "export const host = [Terminal, FitAddon, useState, createRoot, Search];",
      "",
    ].join("\n"),
    "main/infra/terminal/screen.ts": [
      'import fs from "node:fs";',
      'import { finished } from "stream/promises";',
      'import { app } from "electron";',
      'import * as pty from "node-pty";',
      'import { rgPath } from "@vscode/ripgrep";',
      'import { Terminal } from "@xterm/headless";',
      'import { SerializeAddon } from "@xterm/addon-serialize";',
      'import { Compile } from "typebox/compile";',
      "export const screen = [fs, finished, app, pty, rgPath, Terminal, SerializeAddon, Compile];",
      "",
    ].join("\n"),
    "renderer/components/CodePanel/CodeEditor/CodeEditor.tsx": [
      'import { EditorView } from "@codemirror/view";',
      'import { tags } from "@lezer/highlight";',
      'import { hcl } from "codemirror-lang-hcl";',
      "export const editor = [EditorView, tags, hcl];",
      "",
    ].join("\n"),
    "renderer/components/CodePanel/MarkdownPreview/render.ts": [
      'import MarkdownIt from "markdown-it";',
      'import { parse } from "yaml";',
      "export const md = [MarkdownIt, parse];",
      "",
    ].join("\n"),
    "renderer/components/CodePanel/render.ts": [
      'import { createHighlighter } from "shiki";',
      'import { diffLines } from "diff";',
      "export const render = [createHighlighter, diffLines];",
      "",
    ].join("\n"),
    "renderer/App.tsx": 'import "@xterm/xterm/css/xterm.css";\nexport const app = 1;\n',
    "renderer/components/TopicView/TopicView.tsx": [
      'import type { ILink } from "@xterm/xterm";',
      'import { diffLines } from "diff";',
      'import { custom } from "custom-lib";',
      'import { sub } from "custom-lib/sub";',
      'import { scoped } from "@org/unregistered/part";',
      "export const topic = [diffLines, custom, sub, scoped] as unknown as ILink;",
      "",
    ].join("\n"),
    "renderer/components/CodePanel/PreviewPanel.tsx":
      'import { EditorView } from "@codemirror/view";\nexport const p = EditorView;\n',
    "main/services/sessions/screen.ts":
      'import { Terminal } from "@xterm/headless";\nexport const s = Terminal;\n',
  });

  assert.deepEqual(violationsOf(root, "library-boundaries"), [
    "main/services/sessions/screen.ts: imports @xterm/headless outside main/infra/terminal",
    "renderer/App.tsx: imports @xterm/xterm outside renderer/components/TerminalHost, mobile",
    "renderer/components/CodePanel/PreviewPanel.tsx: imports @codemirror/view outside renderer/components/CodePanel/CodeEditor",
    "renderer/components/TopicView/TopicView.tsx: imports @xterm/xterm outside renderer/components/TerminalHost, mobile",
    "renderer/components/TopicView/TopicView.tsx: imports diff outside renderer/components/CodePanel",
    "renderer/components/TopicView/TopicView.tsx: imports unregistered package @org/unregistered",
    "renderer/components/TopicView/TopicView.tsx: imports unregistered package custom-lib",
  ]);
});

test("agents の外で agent の名前を比べると違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/agents/claude/index.ts":
      'export const isClaude = (id: string) => id === "claude";\n',
    "main/services/agents/codex/index.ts": "export const codex = 1;\n",
    "main/services/agents/devin/index.ts": "export const devin = 1;\n",
    "renderer/label.ts":
      'export function label(id: string) {\n  switch (id) {\n    case "codex":\n      return "Codex";\n  }\n  return id === "devin" ? "Devin" : id;\n}\n',
  });

  assert.deepEqual(violationsOf(root, "agent-name-branching"), [
    'renderer/label.ts: branches on "codex"',
    'renderer/label.ts: branches on "devin"',
  ]);
});

test("TODO に載っている違反は一時的に見逃し、新しい違反と直った行と理由の無い行を返す", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts": 'import { app } from "electron";\napp.quit();\n',
    "main/b.ts": 'import { app } from "electron";\napp.quit();\n',
    "main/c.ts": 'import { app } from "electron";\napp.quit();\n',
  });
  const results = checkTargetRules(loadProject(root), "src");
  const todo = {
    "runtime-modules": {
      "main/a.ts: imports electron": "まだ直さない理由",
      "main/c.ts: imports electron": " ",
      "main/gone.ts: imports electron": "まだ直さない理由",
    },
  };

  const comparison = compareWithTodo(results, todo).find(
    ({ rule }: { rule: { id: string } }) => rule.id === "runtime-modules",
  );

  assert.deepEqual(comparison.added, ["main/b.ts: imports electron"]);
  assert.deepEqual(comparison.fixed, ["main/gone.ts: imports electron"]);
  assert.deepEqual(comparison.unexplained, ["main/c.ts: imports electron"]);
});

test("TODO を作り直すと、書いた理由は残り、新しく載る違反の理由は空になる", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts": 'import { app } from "electron";\napp.quit();\n',
    "main/b.ts": 'import { app } from "electron";\napp.quit();\n',
  });
  const results = checkTargetRules(loadProject(root), "src");
  const todo = {
    "runtime-modules": {
      "main/a.ts: imports electron": "まだ直さない理由",
      "main/gone.ts: imports electron": "まだ直さない理由",
    },
  };

  assert.deepEqual(toTodo(results, todo)["runtime-modules"], {
    "main/a.ts: imports electron": "まだ直さない理由",
    "main/b.ts: imports electron": "",
  });
});

test("CLI は TODO に無い違反と、理由の無い違反で失敗する", (t) => {
  const root = createSourceTree(t, {
    "src/main/a.ts": 'import { app } from "electron";\nexport const a = app;\n',
  });
  const todoPath = path.join(root, "todo.json");

  const failing = spawnSync(
    process.execPath,
    [checkLintScript, "--root", root, "--todo", todoPath],
    {
      encoding: "utf8",
    },
  );
  assert.equal(failing.status, 1);
  assert.match(failing.stderr, /\[runtime-modules\]/);
  assert.match(failing.stderr, /直し方:/);
  assert.match(failing.stderr, /src\/main\/a\.ts: imports electron/);

  spawnSync(process.execPath, [
    checkLintScript,
    "--root",
    root,
    "--todo",
    todoPath,
    "--write-todo",
  ]);
  const unexplained = spawnSync(
    process.execPath,
    [checkLintScript, "--root", root, "--todo", todoPath],
    {
      encoding: "utf8",
    },
  );
  assert.equal(unexplained.status, 1);
  assert.match(unexplained.stderr, /まだ直さない理由が書かれていない/);

  const written: Record<string, Record<string, string>> = JSON.parse(
    fs.readFileSync(todoPath, "utf8"),
  );
  const explained = Object.fromEntries(
    Object.entries(written).map(([ruleId, reasons]) => [
      ruleId,
      Object.fromEntries(Object.keys(reasons).map((key) => [key, "まだ直さない理由"])),
    ]),
  );
  fs.writeFileSync(todoPath, JSON.stringify(explained));
  const passing = spawnSync(
    process.execPath,
    [checkLintScript, "--root", root, "--todo", todoPath],
    {
      encoding: "utf8",
    },
  );
  assert.equal(passing.status, 0, passing.stderr);
});

test("ソースファイルと CSS ファイルのコメントをすべて違反にし、文字列内の /* や // は許す", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts": [
      "// 行コメント",
      "export const url = 'https://example.com';",
      "/* ブロックコメント */",
      "export const a = 1;",
      "",
    ].join("\n"),
    "renderer/a/A.tsx": "export function A() {\n  return <div>{/* JSX コメント */}</div>;\n}\n",
    "renderer/a/A.module.css": [
      "@layer features {",
      "  /* CSS コメント */",
      '  .a { content: "/* 文字列内 */"; }',
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "no-comments"), [
    "main/a.ts: contains comment at line 1",
    "main/a.ts: contains comment at line 3",
    "renderer/a/A.module.css: contains comment at line 2",
    "renderer/a/A.tsx: contains comment at line 2",
  ]);
});

test("ソースファイルと CSS ファイルの日本語を違反にし、英語と全角句読点だけの正規表現は許す", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts": [
      'export const ok = "Failed to open file";',
      'export const ng = "ファイルを開けません";',
      "export const punctuation = /[、。，．；：！？]/;",
      "",
    ].join("\n"),
    "renderer/a/A.tsx":
      'export function A() {\n  return <button title="閉じる">Close</button>;\n}\n',
    "renderer/a/A.module.css": [
      "@layer features {",
      '  .a::after { content: "必須"; }',
      '  .b::after { content: "Required"; }',
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "no-japanese"), [
    "main/a.ts: contains Japanese text at line 2",
    "renderer/a/A.module.css: contains Japanese text at line 2",
    "renderer/a/A.tsx: contains Japanese text at line 2",
  ]);
});

test("getter を違反にし、メソッドは許す", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts":
      "export class A {\n  get exited(): boolean {\n    return false;\n  }\n  hasExited(): boolean {\n    return false;\n  }\n}\nexport const b = {\n  get size() {\n    return 0;\n  },\n};\n",
  });

  assert.deepEqual(violationsOf(root, "no-getters"), [
    "main/a.ts: defines getter exited",
    "main/a.ts: defines getter size",
  ]);
});

test("private でないフィールドを違反にし、React のクラスコンポーネントの state は許す", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts":
      "export class A {\n  readonly id = 1;\n  static count = 0;\n  private hidden = 2;\n  #secret = 3;\n  constructor(readonly name: string, private other: string) {}\n}\n",
    "renderer/Boundary.tsx":
      'import { Component } from "react";\nexport class Boundary extends Component {\n  state = { error: null };\n}\n',
  });

  assert.deepEqual(violationsOf(root, "no-public-fields"), [
    "main/a.ts: makes A.count a public field",
    "main/a.ts: makes A.id a public field",
    "main/a.ts: makes A.name a public field",
  ]);
});

test("renderer 直下は lib と components のみとし、components 配下は 1 段までの PascalCase ディレクトリと同名 .tsx だけを許す", (t) => {
  const root = createSourceTree(t, {
    "renderer/App.tsx": "export const app = 1;\n",
    "renderer/lib/format.ts": "export const f = 1;\n",
    "renderer/components/CodePanel/index.ts": "export const CodePanel = 1;\n",
    "renderer/components/CodePanel/CodePanel.tsx": "export const CodePanel = 1;\n",
    "renderer/components/CodePanel/ExtraView.tsx": "export const ExtraView = 1;\n",
    "renderer/components/CodePanel/EditModeEditor/index.ts": "export const EditModeEditor = 1;\n",
    "renderer/components/CodePanel/EditModeEditor/EditModeEditor.tsx":
      "export const EditModeEditor = 1;\n",
    "renderer/components/CodePanel/EditModeEditor/Inner.tsx": "export const Inner = 1;\n",
    "renderer/components/CodePanel/EditModeEditor/DeepChild/DeepChild.tsx":
      "export const DeepChild = 1;\n",
    "renderer/components/CodePanel/blame/BlameAnnotation.tsx": "export const b = 1;\n",
    "renderer/components/Loose.tsx": "export const l = 1;\n",
    "renderer/components/code-panel/index.ts": "export const c = 1;\n",
    "renderer/worktrees/View.tsx": "export const v = 1;\n",
    "renderer/ipc/client.ts": "export const x = 1;\n",
  });

  assert.deepEqual(violationsOf(root, "renderer-directories"), [
    "renderer/components/CodePanel/EditModeEditor/DeepChild: is nested more than one level below a top-level component",
    "renderer/components/CodePanel/EditModeEditor/Inner.tsx: does not match its component directory EditModeEditor",
    "renderer/components/CodePanel/ExtraView.tsx: does not match its component directory CodePanel",
    "renderer/components/CodePanel/blame: is not a PascalCase component directory",
    "renderer/components/Loose.tsx: is placed directly under renderer/components",
    "renderer/components/code-panel: is not a PascalCase component directory",
    "renderer/ipc: is not lib or components",
    "renderer/worktrees: is not lib or components",
  ]);
});

test("renderer/components 配下の各ディレクトリの外からは index.ts だけを import でき、親の外から子への直接 import も違反にする", (t) => {
  const root = createSourceTree(t, {
    "renderer/components/CodePanel/index.ts": 'export { CodePanel } from "./CodePanel.js";\n',
    "renderer/components/CodePanel/CodePanel.tsx": [
      'import { helper } from "./helper.js";',
      'import { Child } from "./Child/index.js";',
      'import { inner } from "./Child/inner.js";',
      "export const CodePanel = () => [helper, Child, inner];",
      "",
    ].join("\n"),
    "renderer/components/CodePanel/helper.ts": "export const helper = 1;\n",
    "renderer/components/CodePanel/Child/index.ts": 'export { Child } from "./Child.js";\n',
    "renderer/components/CodePanel/Child/Child.tsx":
      'import { helper } from "../helper.js";\nimport { inner } from "./inner.js";\nexport const Child = () => [helper, inner];\n',
    "renderer/components/CodePanel/Child/inner.ts": "export const inner = 1;\n",
    "renderer/components/TopicView/TopicView.tsx": [
      'import { CodePanel } from "../CodePanel/index.js";',
      'import { helper } from "../CodePanel/helper.js";',
      'import { Child } from "../CodePanel/Child/index.js";',
      "export const TopicView = () => [CodePanel, helper, Child];",
      "",
    ].join("\n"),
    "renderer/App.tsx":
      'import { CodePanel } from "./components/CodePanel/CodePanel.js";\nexport const a = CodePanel;\n',
  });

  assert.deepEqual(violationsOf(root, "component-entry"), [
    "renderer/App.tsx: imports renderer/components/CodePanel/CodePanel.tsx",
    "renderer/components/CodePanel/CodePanel.tsx: imports renderer/components/CodePanel/Child/inner.ts",
    "renderer/components/TopicView/TopicView.tsx: imports renderer/components/CodePanel/Child/index.ts",
    "renderer/components/TopicView/TopicView.tsx: imports renderer/components/CodePanel/helper.ts",
  ]);
});

test("renderer/components 配下の各ディレクトリと .tsx から export する値は代表コンポーネント 1 つだけとする", (t) => {
  const root = createSourceTree(t, {
    "renderer/components/Good/index.ts":
      'export { Good, type GoodProps } from "./Good.js";\nexport type { Extra } from "./types.js";\n',
    "renderer/components/Good/Good.tsx":
      "export interface GoodProps { id: string }\nfunction LocalHelper() {}\nexport function Good(props: GoodProps) { return [props.id, LocalHelper]; }\n",
    "renderer/components/Good/types.ts": "export type Extra = string;\n",
    "renderer/components/Good/NestedGood/index.ts":
      'export { NestedGood } from "./NestedGood.js";\n',
    "renderer/components/Good/NestedGood/NestedGood.tsx": "export function NestedGood() {}\n",
    "renderer/components/Good/NestedMissingIndex/Child.tsx": "export function Child() {}\n",
    "renderer/components/ExtraExport/index.ts":
      'export { ExtraExport } from "./ExtraExport.js";\nexport { helper } from "./helper.js";\n',
    "renderer/components/ExtraExport/ExtraExport.tsx": "export function ExtraExport() {}\n",
    "renderer/components/ExtraExport/helper.ts": "export function helper() {}\n",
    "renderer/components/TwoComponents/index.ts":
      'export { TwoComponents } from "./TwoComponents.js";\n',
    "renderer/components/TwoComponents/TwoComponents.tsx":
      "export function TwoComponents() {}\nexport function Secondary() {}\n",
    "renderer/components/Missing/index.ts": 'export type { OnlyType } from "./types.js";\n',
    "renderer/components/Missing/types.ts": "export type OnlyType = number;\n",
  });

  assert.deepEqual(violationsOf(root, "component-exports"), [
    "renderer/components/ExtraExport/index.ts: exports helper, which is not the component ExtraExport",
    "renderer/components/Good/NestedMissingIndex: is missing index.ts",
    "renderer/components/Missing/index.ts: does not export the component Missing",
    "renderer/components/TwoComponents/TwoComponents.tsx: exports Secondary, which is not the component TwoComponents",
  ]);
});

test("renderer/lib の外で export するフックを違反にし、同じファイルの中だけのフックは許す", (t) => {
  const root = createSourceTree(t, {
    "renderer/lib/useNow.ts": "export function useNow() {\n  return 0;\n}\n",
    "renderer/worktrees/useDetail.ts":
      "export function useDetail() {\n  return 0;\n}\nconst useLocal = () => 0;\nexport const user = 1;\n",
    "renderer/worktrees/View.tsx":
      "function useLater() {\n  return 0;\n}\nexport { useLater };\nconst useShared = () => 0;\nexport default useShared;\n",
  });

  assert.deepEqual(violationsOf(root, "hooks-in-lib"), [
    "renderer/worktrees/View.tsx: exports useLater",
    "renderer/worktrees/View.tsx: exports useShared",
    "renderer/worktrees/useDetail.ts: exports useDetail",
  ]);
});

test("Yuru のクラスを入れる名前がクラス名で終わらないと違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/status.ts": "export class GitHubStatus {}\n",
    "main/use.ts": [
      'import { GitHubStatus } from "./status.js";',
      "const gitHubStatus = new GitHubStatus();",
      "const previousGitHubStatus = new GitHubStatus();",
      "const github = new GitHubStatus();",
      "const grants = new Map();",
      "export function use(status: GitHubStatus | null, gitHubStatus: GitHubStatus): void {}",
      "export interface Uses { github: GitHubStatus }",
      "export class User {",
      "  private readonly monitor = new GitHubStatus();",
      "  constructor(private readonly other: GitHubStatus) {",
      "    this.watcher = new GitHubStatus();",
      "  }",
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "instance-names"), [
    "main/use.ts: names GitHubStatus github",
    "main/use.ts: names GitHubStatus monitor",
    "main/use.ts: names GitHubStatus other",
    "main/use.ts: names GitHubStatus status",
    "main/use.ts: names GitHubStatus watcher",
  ]);
});

test("service どうしの import が、型と shared の契約も含めて循環すると違反にする", (t) => {
  const root = createSourceTree(t, {
    "shared/sessions.ts": "export type Session = { id: string };\n",
    "shared/web/mobile-terminals.ts":
      'import type { Session } from "../sessions.js";\nexport type M = Session;\n',
    "main/services/mobile-terminals/index.ts": "export class MobileTerminals {}\n",
    "main/services/sessions/sessions.ts":
      'import type { Worktrees } from "../worktrees/index.js";\nimport type { M } from "../../../shared/web/mobile-terminals.js";\nexport type S = [Worktrees, M];\n',
    "main/services/worktrees/index.ts": "export class Worktrees {}\n",
    "main/services/worktrees/hooks.ts":
      'import type { Session } from "../../../shared/sessions.js";\nexport type H = Session;\n',
    "main/services/github/github.ts":
      'import type { Worktrees } from "../worktrees/index.js";\nexport type G = Worktrees;\n',
  });

  assert.deepEqual(violationsOf(root, "service-cycles"), [
    "main/services/sessions/sessions.ts: imports main/services/worktrees/index.ts, but worktrees depends on sessions",
    "main/services/sessions/sessions.ts: imports shared/web/mobile-terminals.ts, but mobile-terminals depends on sessions",
    "main/services/worktrees/hooks.ts: imports shared/sessions.ts, but sessions depends on worktrees",
    "shared/web/mobile-terminals.ts: imports shared/sessions.ts, but sessions depends on mobile-terminals",
  ]);
});

test("関数・メソッドの名前が Of・For で終わるか、to・from で始まると違反にする (override は許す)", (t) => {
  const root = createSourceTree(t, {
    "main/names.ts": [
      "export function pullRequestOf(id: string): string { return id; }",
      "export const contentTypeFor = (path: string): string => path;",
      "export function toAppError(error: unknown): unknown { return error; }",
      "export const fromPrompt = (text: string): string => text;",
      "export class Base { toDOM(): void {} }",
      "export class Window extends Base { previewFrameUrlOf(): null { return null; } waitFor(): void {} override toDOM(): void {} }",
      "export interface Source { sourceOf(topic: string): string; load: () => void }",
      "export function getPullRequest(id: string): string { return id; }",
      "export function getHeadCommittedAt(): number { return 0; }",
      "export function togglePanel(): void {}",
      "export const lastOf = 1;",
      "export const toMax = 2;",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "function-names"), [
    "main/names.ts: names contentTypeFor",
    "main/names.ts: names fromPrompt",
    "main/names.ts: names previewFrameUrlOf",
    "main/names.ts: names pullRequestOf",
    "main/names.ts: names sourceOf",
    "main/names.ts: names toAppError",
    "main/names.ts: names toDOM",
    "main/names.ts: names waitFor",
  ]);
});

test("service の外で作る service のクラスが、そのクラスの名前のファイルに無いと違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/github/github-status.ts": "export class GitHubStatus {}\n",
    "main/services/github/index.ts": 'export { GitHubStatus } from "./github-status.js";\n',
    "main/services/code-search/search.ts": "export class CodeSearch {}\n",
    "main/services/code-search/index.ts": 'export { CodeSearch } from "./search.js";\n',
    "main/index.ts": [
      'import { GitHubStatus } from "./services/github/index.js";',
      'import { CodeSearch } from "./services/code-search/index.js";',
      "export const made = [new GitHubStatus(), new CodeSearch()];",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "class-files"), [
    "main/index.ts: creates CodeSearch declared outside its own file",
  ]);
});

test("src のどこからも import されていない export を違反にし、テストからの import は数えない", (t) => {
  const root = createSourceTree(t, {
    "src/main/a.ts": [
      "export function used() { return 1; }",
      "export function testedOnly() { return 1; }",
      "export function unused() { return 1; }",
      "export type UnusedType = number;",
      "",
    ].join("\n"),
    "src/main/b.ts": 'import { used } from "./a.js";\nexport { used as reexported };\n',
    "src/main/c.ts": 'import { reexported } from "./b.js";\nexport const c = reexported;\n',
    "src/main/d.ts": 'import * as all from "./c.js";\nconsole.log(all);\n',
    "test/a.test.mjs": 'import { testedOnly } from "../src/main/a.ts";\nconsole.log(testedOnly);\n',
  });

  assert.deepEqual(violationsOf(path.join(root, "src"), "no-unused-exports"), [
    "main/a.ts: exports UnusedType that nothing imports",
    "main/a.ts: exports testedOnly that nothing imports",
    "main/a.ts: exports unused that nothing imports",
  ]);
});

test("import() は分割代入した名前だけを使ったとみなし、それ以外の形なら全部を使ったとみなす", (t) => {
  const root = createSourceTree(t, {
    "main/a.ts": "export function used() { return 1; }\nexport function unused() { return 1; }\n",
    "main/b.ts": "export function kept() { return 1; }\n",
    "main/c.ts": [
      'const { used } = await import("./a.js");',
      'const b = await import("./b.js");',
      "console.log(used, b);",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "no-unused-exports"), [
    "main/a.ts: exports unused that nothing imports",
  ]);
});

test("クラスの外から使われていない公開メソッドを違反にし、テストからの利用は数えない", (t) => {
  const root = createSourceTree(t, {
    "src/main/store.ts": [
      "export class Store {",
      "  load() { return this.read(); }",
      "  read() { return 1; }",
      "  testedOnly() { return 1; }",
      "  private hidden() { return 1; }",
      "}",
      "export class Other {",
      "  read() { return 2; }",
      "}",
      "",
    ].join("\n"),
    "src/main/use.ts": [
      'import { Other, Store } from "./store.js";',
      "const store = new Store();",
      "const previousStore = new Store();",
      "const other = new Other();",
      "export const values = [store.load(), previousStore.load(), other.read()];",
      "",
    ].join("\n"),
    "test/store.test.mjs": [
      'import { Store } from "../src/main/store.ts";',
      "export const t = new Store().testedOnly();",
      "",
    ].join("\n"),
  });

  const violations = violationsOf(path.join(root, "src"), "no-unused-public-methods");

  // Store.read は other.read と同じ名前だが、other は Store のインスタンスの名前ではない。
  assert.deepEqual(violations, [
    "main/store.ts: makes Store.read public, but nothing outside the class uses it",
    "main/store.ts: makes Store.testedOnly public, but nothing outside the class uses it",
  ]);
});

test("shared のファイルが、service の名前でも共通のファイルでもなければ違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/code-search/index.ts": "export const a = 1;\n",
    "main/services/mobile-terminals/index.ts": "export const b = 1;\n",
    "shared/code-search.ts": "export const s = 1;\n",
    "shared/web/mobile-terminals.ts": "export const w = 1;\n",
    "shared/ipc.ts": "export const i = 1;\n",
    "shared/misc.ts": "export const m = 1;\n",
    "shared/web/ipc.ts": "export const wi = 1;\n",
    "shared/web/misc.ts": "export const wm = 1;\n",
    "shared/other/code-search.ts": "export const o = 1;\n",
  });

  assert.deepEqual(violationsOf(root, "shared-files"), [
    "shared/misc.ts: is not named after a service",
    "shared/other/code-search.ts: is not named after a service",
    "shared/web/ipc.ts: is not named after a service",
    "shared/web/misc.ts: is not named after a service",
  ]);
});

test("mobile と shared/web は shared/web だけを使い、renderer・preload は shared/web を使わない", (t) => {
  const root = createSourceTree(t, {
    "shared/ipc.ts": "export const ipc = 1;\n",
    "shared/mobile-terminals.ts":
      'import type { Size } from "./web/mobile-terminals.js";\nexport type State = { size: Size };\n',
    "shared/web/mobile-terminals.ts":
      'import { ipc } from "../ipc.js";\nexport type Size = { cols: number };\nexport const w = ipc;\n',
    "mobile/index.ts":
      'import type { Size } from "../shared/web/mobile-terminals.js";\nimport { ipc } from "../shared/ipc.js";\nexport const m = ipc as unknown as Size;\n',
    "renderer/App.tsx":
      'import type { State } from "../shared/mobile-terminals.js";\nimport type { Size } from "../shared/web/mobile-terminals.js";\nexport type R = [State, Size];\n',
    "preload/index.ts":
      'import type { Size } from "../shared/web/mobile-terminals.js";\nexport type P = Size;\n',
  });

  assert.deepEqual(violationsOf(root, "web-shared-boundary"), [
    "mobile/index.ts: imports shared/ipc.ts",
    "preload/index.ts: imports shared/web/mobile-terminals.ts",
    "renderer/App.tsx: imports shared/web/mobile-terminals.ts",
    "shared/web/mobile-terminals.ts: imports shared/ipc.ts",
  ]);
});

test("shared/<service>.ts の IPC 名が service の名前で始まらなければ違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/code-search/index.ts": "export const a = 1;\n",
    "shared/code-search.ts":
      'export const contract = { invokes: { "codeSearch:search": {}, "search:cancel": {} } };\n',
    "shared/ipc.ts": 'export const contract = { channels: { "live:subscribe": {} } };\n',
  });

  assert.deepEqual(violationsOf(root, "ipc-names"), [
    "shared/code-search.ts: uses the IPC name search:cancel",
  ]);
});

test("service の index.ts が、service の名前でないクラスを export すると違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/github/github.ts": "export class GitHub {}\n",
    "main/services/github/github-status.ts": "export class GitHubStatus {}\n",
    "main/services/github/index.ts":
      'export { GitHub } from "./github.js";\nexport { GitHubStatus } from "./github-status.js";\n',
  });

  assert.deepEqual(violationsOf(root, "service-class"), [
    "main/services/github/index.ts: exports GitHubStatus, which is not the service class",
  ]);
});

test("service のクラスを main/index.ts の外で作ると違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/code-search/code-search.ts": "export class CodeSearch {}\n",
    "main/services/code-search/index.ts": 'export { CodeSearch } from "./code-search.js";\n',
    "main/services/preview/preview.ts": [
      'import { CodeSearch } from "../code-search/index.js";',
      "export class Preview {",
      "  private readonly codeSearch = new CodeSearch();",
      "}",
      "",
    ].join("\n"),
    "main/services/preview/index.ts": 'export { Preview } from "./preview.js";\n',
    "main/index.ts": [
      'import { CodeSearch } from "./services/code-search/index.js";',
      'import { Preview } from "./services/preview/index.js";',
      "export const made = [new CodeSearch(), new Preview()];",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "service-construction"), [
    "main/services/preview/preview.ts: creates CodeSearch",
  ]);
});

test("export default を違反にする", (t) => {
  const root = createSourceTree(t, {
    "renderer/Plain.tsx": "export default function Plain() { return null; }\n",
    "renderer/Named.tsx": "export function Named() { return null; }\n",
  });

  assert.deepEqual(violationsOf(root, "no-default-export"), [
    "renderer/Plain.tsx: has a default export",
  ]);
});

test("React の lazy の使用を違反にする", (t) => {
  const root = createSourceTree(t, {
    "renderer/Named.tsx": [
      'import { lazy as load } from "react";',
      'export const Heavy = load(() => import("./Heavy"));',
      "",
    ].join("\n"),
    "renderer/Namespace.tsx": [
      'import * as R from "react";',
      'export const Heavy = R.lazy(() => import("./Heavy"));',
      "",
    ].join("\n"),
    "renderer/Plain.tsx": [
      'import { useState } from "react";',
      "const other = { lazy: 1 };",
      "export const value = [useState, other.lazy];",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "no-lazy"), [
    "renderer/Named.tsx: imports lazy",
    "renderer/Namespace.tsx: uses R.lazy",
  ]);
});

test("同じ data-* 属性を複数ファイルに跨って使うと違反にし、1 ファイル内に閉じるものは許す", (t) => {
  const root = createSourceTree(t, {
    "renderer/List.tsx": [
      "export function List({ id }: { id: string }) {",
      '  return <div data-item-id={id} data-only-here="1" />;',
      "}",
      "",
    ].join("\n"),
    "renderer/Drag.ts": [
      "export function read(el: HTMLElement) {",
      '  return [el.querySelector("[data-item-id]"), el.dataset.otherFlag];',
      "}",
      "",
    ].join("\n"),
    "renderer/Other.tsx": [
      "export function Other(el: HTMLElement | null) {",
      '  return <div data-other-flag="1">{el?.dataset.localOnly}</div>;',
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "no-cross-file-data-attribute"), [
    "renderer/Drag.ts: uses data-item-id shared across files",
    "renderer/Drag.ts: uses data-other-flag shared across files",
    "renderer/List.tsx: uses data-item-id shared across files",
    "renderer/Other.tsx: uses data-other-flag shared across files",
  ]);
});

test("service のクラスの公開メソッドの名前が 1 語なら違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/bookmarks/bookmarks.ts": [
      "export class Bookmarks {",
      "  list() {}",
      "  listWorktreeBookmarks() {}",
      "  private load() {}",
      "}",
      "",
    ].join("\n"),
    "main/services/bookmarks/index.ts": 'export { Bookmarks } from "./bookmarks.js";\n',
    "main/services/bookmarks/store.ts": "export class Store { list() {} }\n",
  });

  assert.deepEqual(violationsOf(root, "service-method-names"), [
    "main/services/bookmarks/bookmarks.ts: names Bookmarks.list with a single word",
  ]);
});

test("service のクラスを、ほかの service の内部ファイルから import すると違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/errors/errors.ts":
      "export interface AppError { message: string }\nexport class Errors {}\n",
    "main/services/errors/index.ts": 'export { Errors, type AppError } from "./errors.js";\n',
    "main/services/worktrees/worktrees.ts":
      'import type { Errors } from "../errors/index.js";\nexport class Worktrees { constructor(readonly errors: Errors) {} }\n',
    "main/services/worktrees/index.ts": 'export { Worktrees } from "./worktrees.js";\n',
    "main/services/worktrees/helper.ts":
      'import type { AppError, Errors } from "../errors/index.js";\nexport type H = [AppError, Errors];\n',
    "main/services/worktrees/type-only.ts":
      'import type { AppError } from "../errors/index.js";\nexport type T = AppError;\n',
    "main/index.ts":
      'import { Errors } from "./services/errors/index.js";\nimport { Worktrees } from "./services/worktrees/index.js";\nexport const w = new Worktrees(new Errors());\n',
    "main/other.ts":
      'import type { Errors } from "./services/errors/index.js";\nexport type O = Errors;\n',
  });

  assert.deepEqual(violationsOf(root, "service-dependencies"), [
    "main/other.ts: imports Errors from main/services/errors/index.ts",
    "main/services/worktrees/helper.ts: imports Errors from main/services/errors/index.ts",
  ]);
});

test("AppError を、service の本体と main/index.ts 以外から import すると違反にする", (t) => {
  const root = createSourceTree(t, {
    "main/services/errors/app-error.ts": "export interface AppError { message: string }\n",
    "main/services/errors/errors.ts":
      'import type { AppError } from "./app-error.js";\nexport class Errors { record(error: AppError) {} }\n',
    "main/services/errors/index.ts":
      'export type { AppError } from "./app-error.js";\nexport { Errors } from "./errors.js";\n',
    "main/services/worktrees/worktrees.ts":
      'import type { AppError } from "../errors/index.js";\nexport class Worktrees { failed(error: AppError) {} }\n',
    "main/services/worktrees/index.ts": 'export { Worktrees } from "./worktrees.js";\n',
    "main/services/worktrees/helper.ts":
      'import type { AppError } from "../errors/index.js";\nexport type H = AppError;\n',
    "main/infra/runner.ts":
      'import type { AppError } from "../services/errors/index.js";\nexport type R = AppError;\n',
    "main/index.ts":
      'import type { AppError } from "./services/errors/index.js";\nexport type I = AppError;\n',
  });

  assert.deepEqual(violationsOf(root, "app-error-imports"), [
    "main/infra/runner.ts: imports AppError from main/services/errors/index.ts",
    "main/services/worktrees/helper.ts: imports AppError from main/services/errors/index.ts",
  ]);
});

test("renderer の CSS は base.css でレイヤー順を宣言し、置き場所に応じた @layer の中に書く", (t) => {
  const root = createSourceTree(t, {
    "renderer/index.tsx": 'import { App } from "./App";\nimport "./base.css";\nconsole.log(App);\n',
    "renderer/App.tsx": "export const App = () => null;\n",
    "renderer/base.css": "@layer base { :root { color-scheme: dark; } }\n",
    "renderer/lib/Button.module.css":
      "@layer features { .button { color: red; } }\n.raw { color: blue; }\n",
    "renderer/search/SearchPane.module.css":
      "@layer features { .codeSearchPane { display: flex; } }\n",
  });

  assert.deepEqual(violationsOf(root, "css-layers"), [
    'renderer/base.css: must start with "@layer base, lib, features;"',
    'renderer/index.tsx: must import "./base.css" first',
    'renderer/lib/Button.module.css: has unlayered block ".raw"',
    "renderer/lib/Button.module.css: uses @layer features, expected @layer lib",
  ]);
});

test("CSS Modules の @layer 直下は単一のクラスにし、::highlight の名前の重複を禁止する", (t) => {
  const root = createSourceTree(t, {
    "renderer/base.css": "@layer base, lib, features;\n@layer base { :root { color: white; } }\n",
    "renderer/lib/Tab.module.css":
      "@layer lib { .tab { :global(.cm-editor) { color: red; } } button { color: blue; } }\n",
    "renderer/search/SearchPane.module.css": [
      "@layer features {",
      "  .codeSearchPane {",
      "    @media (max-width: 400px) { .row { display: none; } }",
      "  }",
      "  .codeSearchPane .outer { color: red; }",
      "  :global(.xterm) { color: red; }",
      "  @container (max-width: 200px) { .x { display: none; } }",
      "  @keyframes search-pulse { to { opacity: 1; } }",
      "  ::highlight(find) { background: yellow; }",
      "}",
      "",
    ].join("\n"),
    "renderer/preview/MarkdownPreview.module.css": [
      "@layer features {",
      "  .markdownPreviewWrap { display: flex; }",
      "  ::highlight(find) { background: yellow; }",
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "css-scoped-selectors"), [
    'renderer/lib/Tab.module.css: uses non-class top-level selector "button"',
    "renderer/preview/MarkdownPreview.module.css: defines duplicate ::highlight(find)",
    "renderer/search/SearchPane.module.css: defines duplicate ::highlight(find)",
    'renderer/search/SearchPane.module.css: uses non-class top-level selector ".codeSearchPane .outer"',
    'renderer/search/SearchPane.module.css: uses non-class top-level selector ":global(.xterm)"',
    "renderer/search/SearchPane.module.css: uses top-level @container outside a root class",
  ]);
});

test("CSS Modules のクラスは styles.name で使い、書いていない名前・使っていないクラス・文字列の class を違反にする", (t) => {
  const root = createSourceTree(t, {
    "renderer/base.css": "@layer base, lib, features;\n",
    "renderer/lib/Legacy.css": "@layer lib { .legacy { color: red; } }\n",
    "renderer/search/SearchPane.module.css": [
      "@layer features {",
      "  .codeSearchPane {",
      "    &.narrow { color: red; }",
      "    :global(.cm-editor) { color: blue; }",
      '    [data-kind="a.b"] { color: green; }',
      "  }",
      "  .unused { display: none; }",
      "}",
      "",
    ].join("\n"),
    "renderer/search/SearchPane.tsx": [
      'import styles from "./SearchPane.module.css";',
      "export function SearchPane({ narrow, state }: { narrow: boolean; state: string }) {",
      "  return (",
      "    <div",
      '      className={`${styles.codeSearchPane} ${narrow ? styles.narrow : ""} ${styles.missing}`}',
      "    >",
      '      <span className={state === "active" ? styles.narrow : "plain"} />',
      "    </div>",
      "  );",
      "}",
      "",
    ].join("\n"),
    "renderer/search/searchDom.ts": [
      'import "./SearchPane.module.css";',
      'import other from "./SearchPane.module.css";',
      "export function mark(element: HTMLElement, key: string) {",
      '  element.classList.add("marked");',
      "  element.className = other[key];",
      "  const draggingClassName = `dragging ${other.narrow}`;",
      "  return [draggingClassName, other];",
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "css-modules"), [
    "renderer/lib/Legacy.css: is not a CSS Module (*.module.css)",
    "renderer/search/SearchPane.module.css: defines .unused that is never used",
    "renderer/search/SearchPane.tsx: uses .missing not defined in renderer/search/SearchPane.module.css",
    'renderer/search/SearchPane.tsx: writes class "plain" as a string',
    "renderer/search/searchDom.ts: imports renderer/search/SearchPane.module.css without a default import",
    "renderer/search/searchDom.ts: passes other of renderer/search/SearchPane.module.css",
    "renderer/search/searchDom.ts: reads other[...] of renderer/search/SearchPane.module.css",
    'renderer/search/searchDom.ts: writes class "dragging" as a string',
    'renderer/search/searchDom.ts: writes class "marked" as a string',
  ]);
});

test("コンポーネントのルートの要素に CSS Modules のクラスを付けるなら、コンポーネント名のクラスを含める", (t) => {
  const root = createSourceTree(t, {
    "renderer/search/search.module.css": [
      "@layer features {",
      "  .codeSearchPane { &.narrow { color: red; } }",
      "  .searchRow { color: blue; }",
      "  .codeSearchBadge { color: green; }",
      "  .codeSearchEmpty { color: gray; }",
      "}",
      "",
    ].join("\n"),
    "renderer/search/CodeSearchPane.tsx": [
      'import styles from "./search.module.css";',
      "export function CodeSearchPane({ narrow }: { narrow: boolean }) {",
      "  if (narrow) {",
      "    return <div className={styles.codeSearchEmpty} />;",
      "  }",
      "  return <div className={`${styles.codeSearchPane} ${styles.narrow}`} />;",
      "}",
      "function CodeSearchRow() {",
      "  return <Row className={styles.searchRow} />;",
      "}",
      "const CodeSearchBadge = () => {",
      '  const className = [styles.codeSearchBadge].join(" ");',
      "  return <span className={className} />;",
      "};",
      "export function Passthrough({ className }: { className: string }) {",
      "  return <span className={className} />;",
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "css-root-class"), [
    "renderer/search/CodeSearchPane.tsx: CodeSearchPane gives its root .codeSearchEmpty without .codeSearchPane",
    "renderer/search/CodeSearchPane.tsx: CodeSearchRow gives its root .searchRow without .codeSearchRow",
  ]);
});

test("renderer の CSS Modules は同じディレクトリの同名ファイルからだけ import し、未使用の CSS ファイルを違反にする", (t) => {
  const root = createSourceTree(t, {
    "renderer/search/SearchPane.module.css":
      "@layer features { .codeSearchPane { display: flex; } }\n",
    "renderer/search/SearchPane.tsx":
      'import styles from "./SearchPane.module.css";\nexport const SearchPane = () => styles.codeSearchPane;\n',
    "renderer/search/OtherPane.tsx":
      'import styles from "./SearchPane.module.css";\nexport const OtherPane = () => styles.codeSearchPane;\n',
    "renderer/bookmarks/BookmarksPane.tsx":
      'import styles from "../search/SearchPane.module.css";\nexport const BookmarksPane = () => styles.codeSearchPane;\n',
    "renderer/bookmarks/Unused.module.css": "@layer features { .unused { display: none; } }\n",
  });

  assert.deepEqual(violationsOf(root, "css-colocation"), [
    "renderer/bookmarks/BookmarksPane.tsx: imports renderer/search/SearchPane.module.css from another directory",
    "renderer/bookmarks/Unused.module.css: is not imported by any file",
    "renderer/search/OtherPane.tsx: imports renderer/search/SearchPane.module.css without a matching file name",
  ]);
});

test("renderer の createContext は renderer/lib の中だけで使える", (t) => {
  const root = createSourceTree(t, {
    "renderer/lib/Toast.tsx":
      'import { createContext } from "react";\nexport const Ok = createContext(null);\n',
    "renderer/sessions/Context.tsx":
      'import { createContext } from "react";\nexport const Bad = createContext(null);\n',
    "renderer/files/Namespace.tsx":
      'import * as React from "react";\nexport const BadNs = React.createContext(null);\n',
  });

  assert.deepEqual(violationsOf(root, "context-in-lib"), [
    "renderer/files/Namespace.tsx: uses React.createContext",
    "renderer/sessions/Context.tsx: imports createContext",
  ]);
});

test("watch の import は useLive.ts に閉じ、live:* チャンネルの直接呼び出しは ipc.ts に閉じる", (t) => {
  const root = createSourceTree(t, {
    "renderer/lib/ipc.ts":
      'export function invoke(_c: string) {}\nexport function subscribe(_c: string) {}\nexport function watch() { invoke("live:subscribe"); subscribe("live:value"); }\n',
    "renderer/lib/useLive.ts": 'import { watch } from "./ipc";\nexport const ok = watch;\n',
    "renderer/preview/Viewer.tsx":
      'import { invoke, watch } from "../lib/ipc";\nexport const bad = [invoke("live:subscribe"), watch];\n',
    "renderer/files/Tree.tsx":
      'import * as ipc from "../lib/ipc";\nexport const badNamespace = ipc;\n',
    "renderer/bookmarks/Pane.tsx":
      'import { invoke } from "../lib/ipc";\nexport const ok = invoke("bookmarks:list");\n',
  });

  assert.deepEqual(violationsOf(root, "live-subscription-entry"), [
    "renderer/files/Tree.tsx: imports * from renderer/lib/ipc.ts",
    "renderer/preview/Viewer.tsx: imports watch from renderer/lib/ipc.ts",
    'renderer/preview/Viewer.tsx: uses "live:subscribe" outside renderer/lib/ipc.ts',
  ]);
});

test("renderer のカスタムフックは毎回新しい参照を直接返さない", (t) => {
  const root = createSourceTree(t, {
    "renderer/lib/hooks.ts": [
      'import { useCallback, useMemo, useState } from "react";',
      "const FALLBACK = { value: 0 };",
      "export function useOkMemo(value: number) {",
      "  return useMemo(() => ({ value }), [value]);",
      "}",
      "export function useOkState() {",
      "  const [state] = useState(FALLBACK);",
      "  return state ?? FALLBACK;",
      "}",
      "export function useOkCallback() {",
      "  const fn = useCallback(() => {}, []);",
      "  return fn;",
      "}",
      "export function useBadObject(value: number) {",
      "  return { value };",
      "}",
      "export function useBadArray(value: number) {",
      "  return [value];",
      "}",
      "export function useBadLocal(value: number) {",
      "  const result = { value };",
      "  return result;",
      "}",
      "export function useBadBranch(ok: boolean) {",
      "  return ok ? FALLBACK : { value: 1 };",
      "}",
      "export function useBadFn() {",
      "  function handle() {}",
      "  return handle;",
      "}",
      "export const useBadArrow = (value: number) => ({ value });",
      "export function notAHook(value: number) {",
      "  return { value };",
      "}",
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "hooks-stable-return"), [
    "renderer/lib/hooks.ts: useBadArray returns a new reference on every render",
    "renderer/lib/hooks.ts: useBadArrow returns a new reference on every render",
    "renderer/lib/hooks.ts: useBadBranch returns a new reference on every render",
    "renderer/lib/hooks.ts: useBadFn returns a new reference on every render",
    "renderer/lib/hooks.ts: useBadLocal returns a new reference on every render",
    "renderer/lib/hooks.ts: useBadObject returns a new reference on every render",
  ]);
});

test("一方向だけの兄弟ディレクトリ依存は許可する", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.ts": 'import { beta } from "../beta/index.js";\nexport { beta };\n',
    "services/beta/index.ts": "export const beta = 1;\n",
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), []);
});

test("兄弟ディレクトリ間の循環依存を検出する", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.ts": 'import { beta } from "../beta/index.js";\nexport { beta };\n',
    "services/beta/index.ts": 'import { alpha } from "../alpha/index.js";\nexport { alpha };\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/index.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
    "services/beta/index.ts: imports services/alpha/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("3つの兄弟ディレクトリをまたぐ循環依存を検出する", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.ts": 'export { beta } from "../beta/index.js";\n',
    "services/beta/index.ts": 'export { gamma } from "../gamma/index.js";\n',
    "services/gamma/index.ts": 'export { alpha } from "../alpha/index.js";\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/index.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> gamma -> alpha)",
    "services/beta/index.ts: imports services/gamma/index.ts (sibling directory cycle: alpha -> beta -> gamma -> alpha)",
    "services/gamma/index.ts: imports services/alpha/index.ts (sibling directory cycle: alpha -> beta -> gamma -> alpha)",
  ]);
});

test("深さが違うファイル間の依存も共通の親を持つ兄弟ディレクトリとして扱う", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/internal/index.ts":
      'import { beta } from "../../beta/index.js";\nexport { beta };\n',
    "services/beta/index.ts":
      'import { alpha } from "../alpha/internal/index.js";\nexport { alpha };\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/internal/index.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
    "services/beta/index.ts: imports services/alpha/internal/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("型だけの import も兄弟ディレクトリ依存に数える", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.ts":
      'import type { Beta } from "../beta/index.js";\nexport type Alpha = Beta;\n',
    "services/beta/index.ts":
      'import { type Alpha } from "../alpha/index.js";\nexport interface Beta { alpha: Alpha }\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/index.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
    "services/beta/index.ts: imports services/alpha/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("型だけの re-export も兄弟ディレクトリ依存に数える", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.ts": 'export type { Beta } from "../beta/index.js";\n',
    "services/beta/index.ts": 'export type { Alpha } from "../alpha/index.js";\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/index.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
    "services/beta/index.ts: imports services/alpha/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("型宣言ファイルからの依存も兄弟ディレクトリ依存に数える", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.d.ts": 'export type { Beta } from "../beta/index.js";\n',
    "services/beta/index.ts": 'export type { Alpha } from "../alpha/index.js";\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/index.d.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
    "services/beta/index.ts: imports services/alpha/index.d.ts (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("import() 型からの依存も兄弟ディレクトリ依存に数える", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.ts": 'export type Alpha = import("../beta/index.js").Beta;\n',
    "services/beta/index.ts": 'export type Beta = import("../alpha/index.js").Alpha;\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/index.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
    "services/beta/index.ts: imports services/alpha/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("文字列リテラルの dynamic import も兄弟ディレクトリ依存に数える", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/index.ts":
      'export async function loadBeta() { return import("../beta/index.js"); }\n',
    "services/beta/index.ts": 'export { loadBeta } from "../alpha/index.js";\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), [
    "services/alpha/index.ts: imports services/beta/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
    "services/beta/index.ts: imports services/alpha/index.ts (sibling directory cycle: alpha -> beta -> alpha)",
  ]);
});

test("同じディレクトリ内のファイル循環は兄弟ディレクトリ循環に数えない", (t) => {
  const root = createSourceTree(t, {
    "services/alpha/one.ts": 'import { two } from "./two.js";\nexport { two };\n',
    "services/alpha/two.ts": 'import { one } from "./one.js";\nexport { one };\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), []);
});

test("ルート直下のファイルは兄弟ディレクトリとして扱わない", (t) => {
  const root = createSourceTree(t, {
    "index.ts": 'import { alpha } from "./alpha/index.js";\nexport { alpha };\n',
    "alpha/index.ts": 'import { root } from "../index.js";\nexport { root };\n',
  });

  assert.deepEqual(violationsOf(root, "sibling-directory-cycles"), []);
});

test("CLI は兄弟ディレクトリ循環のルールと原因の import を表示して失敗する", (t) => {
  const root = createSourceTree(t, {
    "src/services/alpha/index.ts": 'import { beta } from "../beta/index.js";\nexport { beta };\n',
    "src/services/beta/index.ts": 'import { alpha } from "../alpha/index.js";\nexport { alpha };\n',
  });

  const result = spawnSync(process.execPath, [checkLintScript, "--root", root], {
    encoding: "utf8",
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /\[sibling-directory-cycles\]/);
  assert.match(result.stderr, /sibling directory cycle: alpha -> beta -> alpha/);
  assert.match(result.stderr, /src\/services\/alpha\/index\.ts: imports services\/beta\/index\.ts/);
});

test("no-in-operator は in 演算子を違反にし、src と scripts の両方で効く", (t) => {
  const root = createSourceTree(t, {
    "sample.ts": 'export const has = (x: Record<string, unknown>) => "a" in x;\n',
  });

  assert.deepEqual(violationsOf(root, "no-in-operator", "src"), [
    'sample.ts: uses "in" operator at line 1',
  ]);
  assert.deepEqual(violationsOf(root, "no-in-operator", "scripts"), [
    'sample.ts: uses "in" operator at line 1',
  ]);
});

test("no-computed-style は toHaveCSS と getComputedStyle を違反にし、文字列内は無視する", (t) => {
  const root = createSourceTree(t, {
    "sample.test.ts": [
      'import { expect } from "playwright/test";',
      'await expect(row).toHaveCSS("color", "red");',
      'await expect(row).not.toHaveCSS("color", "red");',
      "await row.evaluate((element) => getComputedStyle(element).color);",
      "await row.evaluate((element) => window.getComputedStyle(element).color);",
      'const script = "status.textContent = getComputedStyle(status).color;";',
      'await expect(row).toHaveAccessibleDescription("Reviewed");',
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "no-computed-style", "test/e2e"), [
    "sample.test.ts: uses getComputedStyle at line 4",
    "sample.test.ts: uses getComputedStyle at line 5",
    "sample.test.ts: uses toHaveCSS at line 2",
    "sample.test.ts: uses toHaveCSS at line 3",
  ]);
});

test("no-role-selector は locator() のロール指定を違反にし、data-role や getByRole は許す", (t) => {
  const root = createSourceTree(t, {
    "sample.test.ts": [
      'page.locator(\'[role="button"]\');',
      "page.locator(`role=dialog`);",
      'page.locator(\'[data-role="item"]\');',
      'page.getByRole("button", { name: "Save" });',
      "",
    ].join("\n"),
  });

  assert.deepEqual(violationsOf(root, "no-role-selector", "test/e2e"), [
    "sample.test.ts: passes a role selector to locator() at line 1",
    "sample.test.ts: passes a role selector to locator() at line 2",
  ]);
});

test("lint-rules.mjs のメタ情報と check 実装が 1 対 1 で一致し、全項目が埋まっている", () => {
  assert.equal(rules.length, lintRules.length);
  for (const rule of rules) {
    assert.ok(rule.id.length > 0);
    assert.ok(rule.targets.length > 0);
    assert.ok(rule.rule.length > 0);
    assert.ok(rule.reason.length > 0);
    assert.ok(rule.fix.length > 0);
    assert.equal(typeof rule.check, "function");
  }
});
