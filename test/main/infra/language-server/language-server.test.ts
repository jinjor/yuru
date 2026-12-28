import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { LanguageServer } from "../../../../src/main/infra/language-server/language-server.ts";

let rootPath: string;
let server: LanguageServer | null = null;

beforeEach(() => {
  rootPath = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yuru-lsp-")));
});

afterEach(async () => {
  await server?.stop();
  server = null;
  fs.rmSync(rootPath, { recursive: true, force: true });
});

function createMockLspScript(body: string): string {
  const scriptPath = path.join(rootPath, "mock-lsp.cjs");
  fs.writeFileSync(
    scriptPath,
    `
const bufChunks = [];
let received = Buffer.alloc(0);
function send(msg) {
  const body = Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...msg }), "utf8");
  process.stdout.write("Content-Length: " + body.byteLength + "\\r\\n\\r\\n");
  process.stdout.write(body);
}
process.stdin.on("data", (chunk) => {
  received = Buffer.concat([received, chunk]);
  for (;;) {
    const headerEnd = received.indexOf("\\r\\n\\r\\n");
    if (headerEnd < 0) return;
    const header = received.subarray(0, headerEnd).toString("ascii");
    const m = header.match(/Content-Length:\\s*(\\d+)/i);
    if (!m) return;
    const len = Number(m[1]);
    const bodyStart = headerEnd + 4;
    if (received.byteLength < bodyStart + len) return;
    const msg = JSON.parse(received.subarray(bodyStart, bodyStart + len).toString("utf8"));
    received = received.subarray(bodyStart + len);
    ${body}
  }
});
`,
  );
  return scriptPath;
}

test("進行中の問い合わせがある間は、ディレクトリ追加が起きても差し替え対象にしない", async () => {
  const scriptPath = createMockLspScript(`
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { capabilities: { definitionProvider: true } } });
    } else if (msg.method === "textDocument/definition") {
      setTimeout(() => send({ id: msg.id, result: null }), 400);
    }
  `);
  server = new LanguageServer({ command: process.execPath, args: [scriptPath], settings: {} }, rootPath);
  const filePath = path.join(rootPath, "a.ts");
  fs.writeFileSync(filePath, "const a = 1;\n");

  const pending = server.findDefinitions({
    documents: [{ path: filePath, languageId: "typescript", text: "const a = 1;\n" }],
    path: filePath,
    position: { line: 0, character: 0 },
    signal: new AbortController().signal,
    timeoutMs: 5_000,
  });

  await new Promise((resolve) => setTimeout(resolve, 100));
  fs.mkdirSync(path.join(rootPath, "added-dir"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(server.needsReplacement(), false);

  await pending;
  await expect.poll(() => server?.needsReplacement()).toBe(true);
});

test("書き込み中に子プロセスが閉じても stdin エラーでプロセスを落とさず失敗を返す", async () => {
  const scriptPath = createMockLspScript(`
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { capabilities: { definitionProvider: true } } });
      process.exit(0);
    }
  `);
  server = new LanguageServer({ command: process.execPath, args: [scriptPath], settings: {} }, rootPath);
  const filePath = path.join(rootPath, "a.ts");
  fs.writeFileSync(filePath, "const a = 1;\n");

  await assert.rejects(
    server.findDefinitions({
      documents: [{ path: filePath, languageId: "typescript", text: "const a = 1;\n" }],
      path: filePath,
      position: { line: 0, character: 0 },
      signal: new AbortController().signal,
      timeoutMs: 5_000,
    }),
  );
  assert.equal(server.needsReplacement(), true);
});

test("返事をしないサーバーは時間切れで失敗し、サーバーを止めて差し替え対象にする", async () => {
  const scriptPath = createMockLspScript(`
    if (msg.method === "initialize") {
      send({ id: msg.id, result: { capabilities: { definitionProvider: true } } });
    }
  `);
  server = new LanguageServer({ command: process.execPath, args: [scriptPath], settings: {} }, rootPath);
  const filePath = path.join(rootPath, "a.ts");
  fs.writeFileSync(filePath, "const a = 1;\n");

  await assert.rejects(
    server.findDefinitions({
      documents: [{ path: filePath, languageId: "typescript", text: "const a = 1;\n" }],
      path: filePath,
      position: { line: 0, character: 0 },
      signal: new AbortController().signal,
      timeoutMs: 100,
    }),
    /did not respond within 100ms/,
  );
  assert.equal(server.needsReplacement(), true);
});
