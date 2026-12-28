import assert from "node:assert/strict";
import { test } from "vitest";

import { excerptLine } from "../../../src/main/infra/line-excerpt.ts";

test("短い行は、範囲の指す文字を変えずに返す", () => {
  const line = "\tconst 値 = foo(値);";
  const start = line.lastIndexOf("値");
  const excerpt = excerptLine(line, [{ start, end: start + 1 }], 48);

  const [range] = excerpt.ranges;
  assert.equal(excerpt.line.slice(range.start, range.end), "値");
});

test("長い行は、最初の範囲の周りだけを切り出す", () => {
  const line = `${"a".repeat(5_000)} needle ${"b".repeat(5_000)}`;
  const start = line.indexOf("needle");
  const excerpt = excerptLine(line, [{ start, end: start + 6 }], 16);

  assert.ok(excerpt.line.length < 1_000);
  const [range] = excerpt.ranges;
  assert.equal(excerpt.line.slice(range.start, range.end), "needle");
  assert.equal(excerpt.line.slice(0, range.start), `...${"a".repeat(15)} `);
});
