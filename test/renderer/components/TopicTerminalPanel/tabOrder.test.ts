import assert from "node:assert/strict";
import { test } from "vitest";
import {
  dropSession,
  dropTab,
} from "../../../../src/renderer/components/TopicTerminalPanel/tabOrder.ts";

test("dropTab は session を落とした場所の左隣の session の直後へ移し、タブに無い session の相対順を保つ", () => {
  // s2 はタブに出ていない (runtime が無い)。
  assert.deepEqual(dropTab(["s1", "s2", "s3", "s4"], ["s1", "s4", "s3"], "s4"), [
    "s1",
    "s4",
    "s2",
    "s3",
  ]);
});

test("dropTab は左端に落とした session を全体の先頭へ移す", () => {
  assert.deepEqual(dropTab(["s1", "s2", "s3"], ["s3", "s1"], "s3"), ["s3", "s1", "s2"]);
});

test("dropTab はタブ同士の並びを落としたとおりに保つ", () => {
  assert.deepEqual(dropTab(["s1", "s2"], ["s2", "t1", "s1"], "s2"), ["s2", "t1", "s1"]);
  assert.deepEqual(dropTab(["s1", "s2"], ["s1", "s2", "t1"], "t1"), ["s1", "s2", "t1"]);
});

test("dropTab は素のターミナルをまたいだだけなら session の並びを変えない", () => {
  // s2 はタブに出ていない。[s1, t1, s3] の s3 を t1 の左へ動かした。
  assert.deepEqual(dropTab(["s1", "s2", "s3"], ["s1", "s3", "t1"], "s3"), ["s1", "s2", "s3", "t1"]);
});

test("dropSession は素のターミナルのタブの位置を変えずに session を並べ替える", () => {
  assert.deepEqual(dropSession(["s2", "s1"], ["s1", "t1", "s2"]), ["s2", "t1", "s1"]);
});

test("dropSession はタブに無い session を動かしてもタブ同士の並びを変えない", () => {
  // s2 はタブに出ていない。
  const order = dropSession(["s1", "s3", "s2"], ["s1", "t1", "s3"]);
  assert.deepEqual(order, ["s1", "t1", "s3", "s2"]);
});
