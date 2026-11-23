import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "vitest";

import { statRegularFile } from "../../../src/main/infra/fs.ts";

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yuru-infra-fs-"));
}

test("statRegularFile は通常ファイルだけを返し、不在とディレクトリは null にする", async () => {
  const root = makeTempDir();
  fs.writeFileSync(path.join(root, "file.txt"), "x");

  assert.equal((await statRegularFile(path.join(root, "file.txt")))?.isFile(), true);
  assert.equal(await statRegularFile(root), null);
  assert.equal(await statRegularFile(path.join(root, "missing.txt")), null);
  assert.equal(await statRegularFile(path.join(root, "file.txt", "inner")), null);
});
