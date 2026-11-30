import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "vitest";

import type { ChildProcessWithoutNullStreams } from "node:child_process";
import {
  exec,
  execAllowingFailure,
  execBuffer,
  stopChildProcesses,
  withChildProcess,
} from "../../../src/main/infra/exec.ts";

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
  const output = await exec(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"], cwd, {
    input: Buffer.from("from stdin"),
  });

  assert.equal(output, "from stdin");
});

test("exec は input を読まずに終了するコマンドでも終了コードで成否を返す", async () => {
  const output = await exec(process.execPath, ["-e", 'process.stdout.write("done")'], cwd, {
    input: Buffer.alloc(10 * 1024 * 1024),
  });

  assert.equal(output, "done");
});

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") {
      return false;
    }
    throw error;
  }
}

// 応答を返さない CLI。時間切れは付けない。
function startSilentCommand(onChild: (child: ChildProcessWithoutNullStreams) => void) {
  return withChildProcess("/bin/sh", ["-c", "while :; do sleep 1; done"], cwd, {}, (child) => {
    onChild(child);
    return new Promise(() => {});
  });
}

test("やり取りの途中でも stopChildProcesses で子プロセスが終わる", async () => {
  let pid: number | undefined;
  const pending = startSilentCommand((child) => {
    pid = child.pid;
  });

  await stopChildProcesses();

  assert.ok(pid !== undefined);
  assert.equal(isAlive(pid), false);
  await assert.rejects(pending);
});

test("withChildProcess は stdin の EPIPE を捨て、やり取りを続ける", async () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  const pending = startSilentCommand((spawned) => {
    child = spawned;
  });

  // 止めた子へ要求を書き込もうとすると実際に上がるのがこれ。受け手がいないと
  // uncaughtException になり、プロセスごと落ちる (Electron ではモーダルの
  // エラーダイアログが出たまま固まる)。
  assert.doesNotThrow(() => {
    child?.stdin.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
  });
  const settled = await Promise.race([
    pending.then(
      () => "settled",
      () => "settled",
    ),
    sleep(100, "pending"),
  ]);
  assert.equal(settled, "pending");

  await stopChildProcesses();
  await assert.rejects(pending);
});

test("withChildProcess は EPIPE 以外の stdin のエラーを失敗として返す", async () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  const pending = startSilentCommand((spawned) => {
    child = spawned;
  });

  child?.stdin.emit("error", Object.assign(new Error("write EIO"), { code: "EIO" }));

  await assert.rejects(pending, /write EIO/);
  await stopChildProcesses();
});

for (const completes of [true, false]) {
  test(`withChildProcess は${completes ? "応答後" : "時間切れ後"}も SIGTERM を無視する子の終了を待つ`, async (t) => {
    let child: ChildProcessWithoutNullStreams | undefined;
    t.onTestFinished(() => {
      if (child?.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    });
    const pending = withChildProcess(
      process.execPath,
      [
        "-e",
        "process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 60000);",
      ],
      cwd,
      { timeoutMs: 1_000 },
      (spawned) => {
        child = spawned;
        return new Promise((resolve) => {
          spawned.stdout.once("data", () => {
            if (completes) {
              resolve("response");
            }
          });
        });
      },
    );
    if (completes) {
      assert.equal(await pending, "response");
    } else {
      await assert.rejects(pending, /did not respond/);
    }
    const pid = child?.pid;
    assert.ok(pid !== undefined);
    assert.equal(isAlive(pid), false);
  });
}

test("時間切れになった子は止めてから、失敗として返す", async () => {
  const { stdout, error } = await execAllowingFailure(
    process.execPath,
    ["-e", "console.log(process.pid); setInterval(() => {}, 60000);"],
    cwd,
    { timeoutMs: 500 },
  );

  assert.match(error?.message ?? "", /did not respond within 500ms/);
  assert.equal(isAlive(Number(stdout.trim())), false);
});

test("終了済みの子と起動できなかった子の後片付けは待ち続けない", { timeout: 5_000 }, async () => {
  assert.equal(
    await exec(process.execPath, ["-e", "console.log('done')"], cwd, { timeoutMs: 1_000 }),
    "done\n",
  );
  await assert.rejects(exec("/nonexistent-yuru-cli", [], cwd, { timeoutMs: 1_000 }), {
    code: "ENOENT",
  });
  await stopChildProcesses();
});
