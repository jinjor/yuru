import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import { listDirectory, writeFile } from "../../../../src/main/services/worktree-files/file-io.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yuru-files-"));
}

test("listDirectory はルートの下のディレクトリ 1 段を、ルートからの相対パスで返す", async () => {
  const root = makeTempDir();
  fs.mkdirSync(path.join(root, "sub", "inner"), { recursive: true });
  fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, "b.txt"), "b");
  fs.writeFileSync(path.join(root, "sub", "a.md"), "a");

  assert.deepEqual(
    (await listDirectory(root, ""))?.map(({ path: nodePath, kind }) => ({ path: nodePath, kind })),
    [
      { path: "sub", kind: "directory" },
      { path: "b.txt", kind: "file" },
    ],
  );
  assert.deepEqual(
    (await listDirectory(root, "sub"))?.map(({ path: nodePath, kind }) => ({
      path: nodePath,
      kind,
    })),
    [
      { path: "sub/inner", kind: "directory" },
      { path: "sub/a.md", kind: "file" },
    ],
  );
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

test("writeFile は既存ファイルを更新する", async () => {
  const dir = makeTempDir();
  fs.writeFileSync(path.join(dir, "a.txt"), "old content");

  await writeFile(dir, "a.txt", "new content");

  assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "new content");
});

test("writeFile は長い内容を短い内容で上書きしても残骸を残さない", async () => {
  const dir = makeTempDir();
  fs.writeFileSync(path.join(dir, "a.txt"), "a fairly long original content");

  await writeFile(dir, "a.txt", "short");

  assert.equal(fs.readFileSync(path.join(dir, "a.txt"), "utf8"), "short");
});

test("writeFile は存在しないファイルを作成せず ENOENT で失敗する", async () => {
  const dir = makeTempDir();

  await assert.rejects(
    () => writeFile(dir, "missing.txt", "x"),
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
  assert.equal(fs.existsSync(path.join(dir, "missing.txt")), false);
});

test("writeFile は worktree の外への書き込みを拒否する", async () => {
  const dir = makeTempDir();

  await assert.rejects(() => writeFile(dir, "../escape.txt", "x"), /Invalid path/);
});
