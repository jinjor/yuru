import assert from "node:assert/strict";
import { test } from "vitest";

import { exec, execAllowingFailure, execBuffer } from "../../../src/main/infra/exec.ts";

const cwd = process.cwd();

test("exec は 10MB を超える stdout を途中で終了せず返す", async () => {
  const outputSize = 10 * 1024 * 1024 + 1;
  const output = await exec(
    process.execPath,
    ["-e", `process.stdout.write("x".repeat(${outputSize}))`],
    cwd,
  );

  assert.equal(Buffer.byteLength(output), outputSize);
});

test("execBuffer はバイナリの stdout をそのまま返す", async () => {
  const output = await execBuffer(
    process.execPath,
    ["-e", "process.stdout.write(Buffer.from([0, 255, 1]))"],
    cwd,
  );

  assert.deepEqual(output, Buffer.from([0, 255, 1]));
});

test("exec は失敗したコマンドの stderr と終了コードを返す", async () => {
  await assert.rejects(
    () =>
      exec(
        process.execPath,
        ["-e", 'process.stderr.write("failed detail\\n"); process.exit(7)'],
        cwd,
      ),
    (error: Error & { code?: unknown }) => error.message === "failed detail" && error.code === 7,
  );
});

test("exec は存在しないコマンドの ENOENT を保つ", async () => {
  await assert.rejects(
    () => exec("__yuru_missing_command__", [], cwd),
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
});

test("exec は存在しない cwd をコマンド不在 (ENOENT) と区別する", async () => {
  await assert.rejects(
    () => exec(process.execPath, ["-e", ""], "/nonexistent-yuru-exec-cwd"),
    (error: NodeJS.ErrnoException) =>
      error.message === "Working directory does not exist: /nonexistent-yuru-exec-cwd" &&
      error.code === undefined,
  );
});

test("execAllowingFailure は失敗しても stdout と理由を返す", async () => {
  const { stdout, error } = await execAllowingFailure(
    process.execPath,
    [
      "-e",
      'process.stdout.write("partial"); process.stderr.write("failed detail"); process.exit(1)',
    ],
    cwd,
  );

  assert.equal(stdout, "partial");
  assert.equal(error?.message, "failed detail");
});

test("execAllowingFailure は成功なら error が null", async () => {
  const { stdout, error } = await execAllowingFailure(
    process.execPath,
    ["-e", 'process.stdout.write("ok")'],
    cwd,
  );

  assert.equal(stdout, "ok");
  assert.equal(error, null);
});

test("exec は input を標準入力に渡す", async () => {
  const output = await exec(
    process.execPath,
    ["-e", "process.stdin.pipe(process.stdout)"],
    cwd,
    Buffer.from("from stdin"),
  );

  assert.equal(output, "from stdin");
});

test("exec は input を読まずに終了するコマンドでも終了コードで成否を返す", async () => {
  const output = await exec(
    process.execPath,
    ["-e", 'process.stdout.write("done")'],
    cwd,
    Buffer.alloc(10 * 1024 * 1024),
  );

  assert.equal(output, "done");
});
