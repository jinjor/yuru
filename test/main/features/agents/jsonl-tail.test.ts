import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, vi } from "vitest";

import { readLatestJsonlEntry } from "../../../../src/main/features/agents/jsonl-tail.ts";

function jsonl(...entries: unknown[]): string {
  return `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`;
}

function parsePreview(entry: unknown): unknown {
  return typeof entry === "object" &&
    entry !== null &&
    "kind" in entry &&
    entry.kind === "preview" &&
    "message" in entry
    ? entry.message
    : null;
}

test("末尾側のpreviewが見つかった時点で巨大な過去recordを読まない", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-jsonl-tail-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "session.jsonl");
  fs.writeFileSync(
    filePath,
    jsonl(
      { kind: "other", content: "x".repeat(4 * 1024 * 1024) },
      { kind: "preview", message: "latest" },
      { kind: "other" },
    ),
  );

  const handle = await fs.promises.open(filePath, "r");
  t.onTestFinished(() => handle.close());
  const read = vi.spyOn(handle, "read");

  const stat = await handle.stat();
  assert.deepEqual(await readLatestJsonlEntry(handle, stat.size, parsePreview), {
    entry: "latest",
    completeByteOffset: stat.size,
  });
  const reads = await Promise.all(read.mock.results.map((result) => result.value));
  const totalBytesRead = reads.reduce((total, result) => total + result.bytesRead, 0);
  assert.ok(totalBytesRead < 128 * 1024, `read ${totalBytesRead} bytes`);
});

test("改行のない末尾recordをoffsetに含めず、途中の不完全なJSONを読み飛ばす", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-jsonl-tail-"));
  t.onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, "session.jsonl");
  const complete = jsonl({ kind: "preview", message: "complete" });
  fs.writeFileSync(filePath, `${complete}{"kind":"preview"`);

  const handle = await fs.promises.open(filePath, "r");
  t.onTestFinished(() => handle.close());
  const stat = await handle.stat();

  assert.deepEqual(await readLatestJsonlEntry(handle, stat.size, parsePreview), {
    entry: "complete",
    completeByteOffset: Buffer.byteLength(complete),
  });
});
