import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";

import { submitTerminalInput } from "../../../../src/main/infra/terminal/terminal-input.ts";

// Enter の前の待ちは、偽の時計で進める。
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// 送り終わるまで時計を進める。
async function submit(...args: Parameters<typeof submitTerminalInput>): Promise<void> {
  const submitting = submitTerminalInput(...args);
  await vi.runAllTimersAsync();
  await submitting;
}

test("テキストと Enter を別 write で送る", async () => {
  const writes: string[] = [];
  await submit({ write: (data) => writes.push(data) }, "hello");

  assert.deepEqual(writes, ["\u001b[200~hello\u001b[201~", "\r"]);
});

test("複数行 Markdown は一つの bracketed paste として送る", async () => {
  const writes: string[] = [];
  const input = "# Handoff\n\n- Review\n- Implement\n";

  await submit({ write: (data) => writes.push(data) }, input);

  assert.deepEqual(writes, [`\u001b[200~${input}\u001b[201~`, "\r"]);
});

test("端末制御文字は write 前に拒否する", async () => {
  for (const controlCharacter of ["\r", "\u001b", "\u0003", "\u007f", "\u0085"]) {
    const writes: string[] = [];
    await assert.rejects(
      submitTerminalInput({ write: (data) => writes.push(data) }, `before${controlCharacter}after`),
      /no other terminal control characters/,
    );
    assert.deepEqual(writes, []);
  }
});

test("tab と line feed は通常テキストとして許可する", async () => {
  const writes: string[] = [];
  const input = "heading\n\titem";

  await submit({ write: (data) => writes.push(data) }, input);

  assert.deepEqual(writes, [`\u001b[200~${input}\u001b[201~`, "\r"]);
});
