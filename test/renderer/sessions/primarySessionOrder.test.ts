import assert from "node:assert/strict";
import { test } from "vitest";

import type { PrimarySessionListItem } from "../../../src/shared/sessions.ts";
import {
  sortPrimarySessionsByKeys,
  toPrimarySessionOrder,
} from "../../../src/renderer/sessions/primarySessionOrder.ts";

// 全体は A B C D E で、タブに出ているのは runtime を持つ A C E だけ。
const primarySessionKeys = ["A", "B", "C", "D", "E"];

test("toPrimarySessionOrder は左端に落としたタブを全体の先頭へ移す", () => {
  assert.deepEqual(toPrimarySessionOrder(primarySessionKeys, ["E", "A", "C"], "E"), [
    "E",
    "A",
    "B",
    "C",
    "D",
  ]);
});

test("toPrimarySessionOrder は落としたタブを左隣のタブの直後へ移す", () => {
  // A を C と E の間へ。B は動かず、前にいた A が抜けて先頭になるだけ。
  assert.deepEqual(toPrimarySessionOrder(primarySessionKeys, ["C", "A", "E"], "A"), [
    "B",
    "C",
    "A",
    "D",
    "E",
  ]);
});

test("toPrimarySessionOrder は右端に落としても最後のタブの直後まで", () => {
  // 末尾の D はタブに出ていないので、全体の末尾には届かない。
  assert.deepEqual(toPrimarySessionOrder(["A", "B", "C", "D"], ["B", "C", "A"], "A"), [
    "B",
    "C",
    "A",
    "D",
  ]);
});

function primarySession(agentSessionKey: string | null): PrimarySessionListItem {
  return {
    provider: "claude",
    agentSessionKey,
    activeTerminalRuntimeId: null,
    state: "inactive",
    activityState: "waiting",
    preview: "",
  };
}

test("sortPrimarySessionsByKeys は並びに無い session を末尾に残す", () => {
  // C はドラッグ中に増えた session、null は key がまだ決まっていない session。
  const sorted = sortPrimarySessionsByKeys(
    [primarySession("A"), primarySession(null), primarySession("B"), primarySession("C")],
    ["B", "A"],
  );
  assert.deepEqual(
    sorted.map((session) => session.agentSessionKey),
    ["B", "A", null, "C"],
  );
});
