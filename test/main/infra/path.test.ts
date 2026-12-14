import assert from "node:assert/strict";
import { test } from "vitest";

import { isPathWithin } from "../../../src/main/infra/path.ts";

test("isPathWithin は同一パスと配下のみ true にする", () => {
  const parent = "/root/dir/child-a";

  assert.equal(isPathWithin(parent, parent), true);
  assert.equal(isPathWithin(parent, `${parent}/src/app.ts`), true);
  // 同じ接頭辞でも別ディレクトリ (child-a と child-ab) は外
  assert.equal(isPathWithin(parent, "/root/dir/child-ab"), false);
  assert.equal(isPathWithin(parent, "/root"), false);
  assert.equal(isPathWithin(parent, "/other"), false);
  assert.equal(isPathWithin(parent, `${parent}/../child-b`), false);
});

test("isPathWithin は .. で始まる名前の子を配下とみなす", () => {
  const parent = "/root/dir/child-a";

  assert.equal(isPathWithin(parent, `${parent}/..foo`), true);
  assert.equal(isPathWithin(parent, `${parent}/..foo/app.ts`), true);
});
