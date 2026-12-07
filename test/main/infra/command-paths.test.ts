import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, test, vi } from "vitest";

import { resolveCommandPaths } from "../../../src/main/infra/command-paths.ts";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yuru-command-paths-test-"));

afterAll(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

// ログインシェルの代わりに、渡されたスクリプトをそのまま実行する sh を使う。
// -i -l を付けても sh は素直に -c のスクリプトを実行する。
beforeEach(() => {
  vi.stubEnv("SHELL", "/bin/sh");
});

// スクリプトを実行せず、output を出して終わるシェル。
function stubShellPrinting(output: string): void {
  const shell = path.join(tempDir, `shell-${fs.readdirSync(tempDir).length}`);
  fs.writeFileSync(shell, `#!/bin/sh\nprintf '%b' '${output}'\n`, { mode: 0o755 });
  vi.stubEnv("SHELL", shell);
}

test("見つかったコマンドだけを、ログインシェルの PATH つきで返す", async () => {
  const { found, error } = await resolveCommandPaths(["sh", "definitely-not-a-command"]);

  assert.equal(error, null);
  assert.deepEqual([...found.keys()], ["sh"]);
  const sh = found.get("sh");
  assert.ok(sh);
  assert.ok(sh.path.endsWith("/sh"));
  assert.equal(sh.pathEnv.length > 0, true);
});

test("1 つも見つからなくても、失敗にせず空を返す", async () => {
  const { found, error } = await resolveCommandPaths(["definitely-not-a-command"]);

  assert.equal(error, null);
  assert.equal(found.size, 0);
});

test("シェルが途中で終わったら、それまでに見つかった分と失敗を返す", async () => {
  // 目印の行の前に終わる。最後の行は改行で終わっていないので、書きかけとして読まない。
  stubShellPrinting("env\\tPATH\\t/bin\\ncmd\\tclaude\\t/bin/claude\\ncmd\\tcodex\\t/bin/co");

  const { found, error } = await resolveCommandPaths(["claude", "codex"]);

  assert.deepEqual([...found.keys()], ["claude"]);
  assert.match(error?.message ?? "", /login shell exited before resolving/);
});

test("シェルが即座に終わったときは失敗にする (未インストールと区別する)", async () => {
  // 出力が空になる点は「1 つも見つからなかった」場合と同じなので、目印の行が出ていない
  // ことで区別できている必要がある。
  vi.stubEnv("SHELL", "/usr/bin/false");

  const { found, error } = await resolveCommandPaths(["sh"]);

  assert.equal(found.size, 0);
  assert.match(error?.message ?? "", /login shell exited before resolving/);
});

test("シェルが存在しないときも失敗にする", async () => {
  vi.stubEnv("SHELL", "/nonexistent/shell");

  const { found, error } = await resolveCommandPaths(["sh"]);

  assert.equal(found.size, 0);
  assert.match(error?.message ?? "", /ENOENT/);
});
