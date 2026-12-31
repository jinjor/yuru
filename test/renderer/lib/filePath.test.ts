import assert from "node:assert/strict";
import { test } from "vitest";

import {
  isAbsolutePath,
  splitDirectoryPath,
  resolveAbsolutePath,
  resolveRootRelativePath,
} from "../../../src/renderer/lib/filePath.ts";

test("isAbsolutePath は先頭が / のパスを絶対パスとみなす", () => {
  assert.equal(isAbsolutePath("/tmp/out"), true);
  assert.equal(isAbsolutePath("src/app.ts"), false);
  assert.equal(isAbsolutePath(""), false);
});

test("resolveRootRelativePath はルートの下のパスだけを相対パスにする", () => {
  assert.equal(resolveRootRelativePath("/tmp/out", "/tmp/out"), "");
  assert.equal(resolveRootRelativePath("/tmp/out", "/tmp/out/logs/run.log"), "logs/run.log");
  assert.equal(resolveRootRelativePath("/tmp/out", "/tmp/output/a.md"), null);
  assert.equal(resolveRootRelativePath("/tmp/out", "/tmp"), null);
  assert.equal(resolveRootRelativePath("/", "/tmp/a.md"), "tmp/a.md");
});

test("resolveAbsolutePath はルートからの相対パスを絶対パスに戻す", () => {
  assert.equal(resolveAbsolutePath("/tmp/out", ""), "/tmp/out");
  assert.equal(resolveAbsolutePath("/tmp/out", "logs/run.log"), "/tmp/out/logs/run.log");
  assert.equal(resolveAbsolutePath("/", "tmp"), "/tmp");
});

test("splitDirectoryPath はディレクトリ名と親のパスに分ける", () => {
  assert.deepEqual(splitDirectoryPath("/tmp/some/directory"), {
    name: "directory",
    parent: "/tmp/some",
  });
  assert.deepEqual(splitDirectoryPath("/tmp"), { name: "tmp", parent: "/" });
});
