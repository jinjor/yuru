import assert from "node:assert/strict";
import { test } from "vitest";
import { reorderSessionsByTabDrop } from "../../../../src/renderer/components/TopicTerminalPanel/sessionOrder.ts";

test("reorderSessionsByTabDrop は落とした場所の左隣のタブの直後へ移し、タブに無い session の相対順を保つ", () => {
  // s2 はタブに出ていない (runtime が無い)。
  assert.deepEqual(reorderSessionsByTabDrop(["s1", "s2", "s3", "s4"], ["s1", "s4", "s3"], "s4"), [
    "s1",
    "s4",
    "s2",
    "s3",
  ]);
});

test("reorderSessionsByTabDrop は左端に落とした session を全体の先頭へ移す", () => {
  assert.deepEqual(reorderSessionsByTabDrop(["s1", "s2", "s3"], ["s3", "s1"], "s3"), ["s3", "s1", "s2"]);
});
