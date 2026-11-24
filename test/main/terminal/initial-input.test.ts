import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";

import { deliverInitialInput } from "../../../src/main/terminal/initial-input.ts";

// Enter の前と verify の間の待ちは、偽の時計で進める。
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

// 送り終わるまで時計を進める。
async function deliver(...args: Parameters<typeof deliverInitialInput>): Promise<boolean> {
  const delivering = deliverInitialInput(...args);
  await vi.runAllTimersAsync();
  return delivering;
}

test("テキストと Enter を別 write で送る", async () => {
  const writes: string[] = [];
  const delivered = await deliver({ write: (data) => writes.push(data) }, "hello");

  assert.equal(delivered, true);
  assert.deepEqual(writes, ["\u001b[200~hello\u001b[201~", "\r"]);
});

test("verify が記録を確認できれば true を返す", async () => {
  const writes: string[] = [];
  let verifyCalls = 0;
  const delivered = await deliver({ write: (data) => writes.push(data) }, "hello", {
    verify: async () => {
      verifyCalls += 1;
      return verifyCalls >= 2;
    },
  });

  assert.equal(delivered, true);
  assert.ok(verifyCalls >= 2);
  assert.deepEqual(writes, ["\u001b[200~hello\u001b[201~", "\r"]);
});

test("verify が timeout すれば false を返す", async () => {
  const delivered = await deliver({ write: () => {} }, "hello", {
    verify: async () => false,
  });

  assert.equal(delivered, false);
});

test("複数行 Markdown は一つの bracketed paste として送る", async () => {
  const writes: string[] = [];
  const input = "# Handoff\n\n- Review\n- Implement\n";

  await deliver({ write: (data) => writes.push(data) }, input);

  assert.deepEqual(writes, [`\u001b[200~${input}\u001b[201~`, "\r"]);
});

test("端末制御文字は write 前に拒否する", async () => {
  for (const controlCharacter of ["\r", "\u001b", "\u0003", "\u007f", "\u0085"]) {
    const writes: string[] = [];
    await assert.rejects(
      deliverInitialInput({ write: (data) => writes.push(data) }, `before${controlCharacter}after`),
      /no other terminal control characters/,
    );
    assert.deepEqual(writes, []);
  }
});

test("tab と line feed は通常テキストとして許可する", async () => {
  const writes: string[] = [];
  const input = "heading\n\titem";

  await deliver({ write: (data) => writes.push(data) }, input);

  assert.deepEqual(writes, [`\u001b[200~${input}\u001b[201~`, "\r"]);
});
