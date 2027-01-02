import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import { listDirectory } from "../../../../src/main/services/filesystem/directory.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yuru-filesystem-"));
}

test("listDirectory はルートの下のディレクトリ 1 段を、相対パスと絶対パス付きで返す", async () => {
  const root = makeTempDir();
  fs.mkdirSync(path.join(root, "sub", "inner"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, "b.txt"), "b");
  fs.writeFileSync(path.join(root, "sub", "a.md"), "a");

  assert.deepEqual(await listDirectory(root, ""), [
    { name: "sub", path: "sub", absolutePath: path.join(root, "sub"), kind: "directory" },
    { name: "b.txt", path: "b.txt", absolutePath: path.join(root, "b.txt"), kind: "file" },
  ]);
  assert.deepEqual(await listDirectory(root, "sub"), [
    {
      name: "inner",
      path: "sub/inner",
      absolutePath: path.join(root, "sub", "inner"),
      kind: "directory",
    },
    {
      name: "a.md",
      path: "sub/a.md",
      absolutePath: path.join(root, "sub", "a.md"),
      kind: "file",
    },
  ]);
});

test("listDirectory はディレクトリが無ければ null を返す", async () => {
  const root = makeTempDir();
  fs.writeFileSync(path.join(root, "file.txt"), "x");

  assert.equal(await listDirectory(root, "missing"), null);
  assert.equal(await listDirectory(root, "file.txt"), null);
  fs.rmSync(root, { recursive: true });
  assert.equal(await listDirectory(root, ""), null);
});

test("listDirectory はルートの外を拒否する", async () => {
  const root = makeTempDir();

  await assert.rejects(listDirectory(root, ".."), /Invalid path/);
});
