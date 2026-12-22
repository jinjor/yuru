import { expect, test, type ElectronApplication } from "playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { createE2eContext, launchYuru } from "./helpers";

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

for (const shutdown of ["SIGTERM", "repeated quit"] as const) {
  test(`${shutdown} waits for the plan usage process to exit`, async () => {
    const context = await createE2eContext();
    const pidFile = path.join(context.tmpHome, "codex.pid");
    const codex = path.join(context.tmpHome, "codex");
    const shell = path.join(context.tmpHome, "resolve-shell");
    let app: ElectronApplication | null = null;
    let parent: ChildProcess | undefined;
    let childPid: number | undefined;
    try {
      // SIGKILL フォールバックが必要になる偽の usage サーバー。終了処理が初期化と競合しないよう、
      // PID を書き出す前にハンドラを登録しておく。
      await writeFile(
        codex,
        `#!${process.execPath}\n` +
          `process.on('SIGTERM', () => {});\n` +
          `require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));\n` +
          `setInterval(() => {}, 60000);\n`,
        { mode: 0o755 },
      );
      // インストール済みの CLI は起動せず、この偽 provider だけを解決させる。
      await writeFile(
        shell,
        `#!/bin/sh\nprintf 'env\\tPATH\\t/usr/bin:/bin\\ncmd\\tcodex\\t%s\\nyuru-resolved\\n' '${codex}'\n`,
        { mode: 0o755 },
      );
      app = await launchYuru(context, { env: { SHELL: shell } });
      parent = app.process();
      await expect
        .poll(async () => {
          childPid = Number(await readFile(pidFile, "utf8").catch(() => "0"));
          return childPid > 0;
        })
        .toBe(true);
      const parentPid = parent.pid!;
      if (shutdown === "SIGTERM") {
        parent.kill("SIGTERM");
      } else {
        await app.evaluate(({ app }) => {
          setTimeout(() => {
            app.quit();
            app.quit();
          }, 0);
        });
      }
      // 親の終了時点で子の生存を確認することで、後始末より先に終了してしまう不具合を検出する。
      await expect.poll(() => isAlive(parentPid)).toBe(false);
      expect(isAlive(childPid!)).toBe(false);
    } finally {
      // 修正前の失敗時に子が孤児になったケースも後片付けする。
      if (childPid && isAlive(childPid)) {
        process.kill(childPid, "SIGKILL");
      }
      if (parent?.pid && isAlive(parent.pid)) {
        parent.kill("SIGKILL");
      }
      await context.cleanup();
    }
  });
}
