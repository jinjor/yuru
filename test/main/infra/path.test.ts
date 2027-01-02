import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  expandHomePath,
  isPathWithin,
  normalizeRelativePath,
  resolvePathUnderRoot,
} from "../../../src/main/infra/path.ts";

test("expandHomePath は先頭の ~ と ~/ をホームディレクトリへ展開する", () => {
  const home = os.homedir();

  assert.equal(expandHomePath("~"), home);
  assert.equal(expandHomePath("~/"), home);
  assert.equal(expandHomePath("~/.claude/settings.json"), path.join(home, ".claude/settings.json"));
  // 別ユーザー記法や途中の ~、通常のパスは変えない。
  assert.equal(expandHomePath("~other/file.txt"), "~other/file.txt");
  assert.equal(expandHomePath("src/~/file.txt"), "src/~/file.txt");
  assert.equal(expandHomePath("src/app.ts"), "src/app.ts");
  assert.equal(expandHomePath("/tmp/file.txt"), "/tmp/file.txt");
});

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

test("normalizeRelativePath は OS 区切り文字を / に揃える", () => {
  assert.equal(normalizeRelativePath(path.join("a", "b", "c.ts")), "a/b/c.ts");
});

test("resolvePathUnderRoot はルートの下のパスを絶対パスにし、外に出るパスを拒否する", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-path-utils-"));

  assert.equal(resolvePathUnderRoot(root), root);
  assert.equal(resolvePathUnderRoot(root, "a/b.txt"), path.join(root, "a", "b.txt"));
  assert.throws(() => resolvePathUnderRoot(root, ".."), /Invalid path/);
  assert.throws(() => resolvePathUnderRoot(root, "a/../../b"), /Invalid path/);
});
