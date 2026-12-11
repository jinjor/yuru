import {
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "child_process";
import fs from "fs";
import { pipeline } from "stream/promises";

// ここで起動して、まだ動いている子プロセス。実行や取得の途中でアプリが終了すると、
// 子を止める処理が走らず、親だけが消えて子が残る。終了時にまとめて止められるよう控えておく。
const runningChildProcesses = new Set<ChildProcess>();
// SIGTERM で終わらない子がいても止める処理が終わるよう、この猶予の後に SIGKILL する。
const KILL_GRACE_MS = 2_000;

interface ExecOptions {
  // 標準入力に書き込んで閉じる。渡さなければ空の入力になる。
  input?: Buffer;
  // 子プロセスの環境変数。渡さなければ Yuru のものを引き継ぐ。
  env?: NodeJS.ProcessEnv;
  // この時間で終わらなければ止めて、失敗として返す。渡さなければ終わるまで待つ。
  timeoutMs?: number;
}

interface ChildProcessOptions {
  // 子プロセスの環境変数。渡さなければ Yuru のものを引き継ぐ。
  env?: NodeJS.ProcessEnv;
  // やり取りがこの時間で終わらなければ止めて、失敗として返す。渡さなければ時間切れはない。
  timeoutMs?: number;
}

interface RunResult {
  stdout: Buffer;
  // コマンドが失敗したときだけ入る。成功なら null。
  error: Error | null;
}

export async function exec(
  cmd: string,
  args: string[],
  cwd: string,
  options: ExecOptions = {},
): Promise<string> {
  return (await execBuffer(cmd, args, cwd, options)).toString("utf-8");
}

export async function execBuffer(
  cmd: string,
  args: string[],
  cwd: string,
  options: ExecOptions = {},
): Promise<Buffer> {
  const { stdout, error } = await run(cmd, args, cwd, options);
  if (error) {
    throw error;
  }
  return stdout;
}

// stdout をメモリに溜めず、そのままファイルへ書き出す。大きな出力の取り出し用。
export async function execToFile(
  cmd: string,
  args: string[],
  cwd: string,
  destPath: string,
): Promise<void> {
  const child = spawnChildProcess(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
  const stderrChunks: Buffer[] = [];
  let spawnError: NodeJS.ErrnoException | null = null;
  child.stderr.on("data", (chunk: Buffer) => {
    stderrChunks.push(chunk);
  });
  child.on("error", (error: NodeJS.ErrnoException) => {
    spawnError = error;
  });

  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
  const [, exit] = await Promise.all([
    pipeline(child.stdout, fs.createWriteStream(destPath)),
    closed,
  ]);

  if (spawnError || exit.code !== 0) {
    const detail = Buffer.concat(stderrChunks).toString("utf-8").trim();
    const commandFailure = exit.signal
      ? `${cmd} was terminated by ${exit.signal}`
      : `${cmd} exited with code ${exit.code ?? "unknown"}`;
    const error = new Error(detail || (spawnError as Error | null)?.message || commandFailure);
    Object.assign(error, {
      code: (spawnError as NodeJS.ErrnoException | null)?.code ?? exit.code,
      cause: spawnError ?? undefined,
    });
    throw error;
  }
}

// 失敗しても投げず、そこまでに出た stdout と失敗の理由を両方返す。エラーを報告しつつ
// 使える出力も stdout に出すコマンド (gh api graphql など) のためのもの。
export async function execAllowingFailure(
  cmd: string,
  args: string[],
  cwd: string,
  options: ExecOptions = {},
): Promise<{ stdout: string; error: Error | null }> {
  const { stdout, error } = await run(cmd, args, cwd, options);
  return { stdout: stdout.toString("utf-8"), error };
}

// exec が投げたエラーが、コマンドがその終了コードで終わったことによるものか。
export function isExitCode(error: unknown, code: number): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

// 子プロセスを起動し、やり取りを talk に任せる。talk が結果を返すか、プロセスが落ちるか、
// 時間切れになるまで待ち、どの場合も最後にプロセスを止めて、終わるまで待つ。サーバとして
// 起動する CLI のように、自分からは終わらないものとやり取りするためのもの。
export async function withChildProcess<T>(
  cmd: string,
  args: string[],
  cwd: string,
  options: ChildProcessOptions,
  talk: (child: ChildProcessWithoutNullStreams) => Promise<T>,
): Promise<T> {
  const child = spawnChildProcess(cmd, args, {
    cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      talk(child),
      new Promise<never>((_, reject) => {
        child.on("error", reject);
        // 止めた後や終わった後に stdin への書き込みが残っていると EPIPE が上がる。書けなかった
        // こと自体は、続いて起きる close が「応答前に終了した」として伝えるので、EPIPE は捨てる。
        // 受け手がいないと main プロセスの uncaughtException になり、Electron がモーダルの
        // エラーダイアログを出してアプリ全体が固まるので、ほかの書き込み失敗も失敗として受ける。
        child.stdin.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "EPIPE") {
            reject(error);
          }
        });
        // やり取りの途中でプロセスが落ちたら、時間切れを待たずに理由を返す。
        child.on("close", (code, signal) => {
          reject(
            new Error(
              signal
                ? `${cmd} was terminated by ${signal}`
                : `${cmd} exited with code ${code ?? "unknown"} before responding`,
            ),
          );
        });
        if (options.timeoutMs !== undefined) {
          const timeoutMs = options.timeoutMs;
          timer = setTimeout(() => {
            reject(new Error(`${cmd} did not respond within ${timeoutMs}ms`));
          }, timeoutMs);
        }
      }),
    ]);
  } finally {
    clearTimeout(timer);
    await killAndWait(child);
  }
}

// ここで起動して、まだ動いている子プロセスを全部止め、終わるまで待つ。アプリの終了時に呼ぶ。
// これを待ってから終了すれば、子は残らない。
export async function stopChildProcesses(): Promise<void> {
  await Promise.all(Array.from(runningChildProcesses, killAndWait));
}

function recordSpawn(cmd: string, args: readonly string[]): void {
  const logPath = process.env.YURU_EXEC_LOG_PATH;
  if (!logPath) {
    return;
  }
  fs.appendFileSync(logPath, `${JSON.stringify({ cmd, args })}\n`);
}

// node の spawn と同じ使い方で子プロセスを起動する。違いは、起動した子を一覧に控えて、
// アプリの終了時に止めること。引数と戻り値の型も spawn のものをそのまま使う。
export const spawnChildProcess = ((
  cmd: string,
  args: readonly string[],
  options: SpawnOptions,
): ChildProcess => {
  recordSpawn(cmd, args);
  const child = spawn(cmd, args, options);
  runningChildProcesses.add(child);
  const forget = () => {
    runningChildProcesses.delete(child);
  };
  child.once("exit", forget);
  child.once("error", forget);
  return child;
}) as typeof spawn;

// Yuru が終了しても走り続ける子プロセスを起動する。一覧には控えないので、終了時にも止めない。
// 起動できた時点で返り、終了は待たない。
export async function spawnDetachedProcess(
  cmd: string,
  args: readonly string[],
  options: SpawnOptions,
): Promise<void> {
  recordSpawn(cmd, args);
  const child = spawn(cmd, args, { ...options, detached: true });
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", () => resolve());
    child.once("error", reject);
  });
  child.unref();
}

// SIGTERM を送り、猶予のうちに終わらなければ SIGKILL を送って、終わるまで待つ。
function killAndWait(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, KILL_GRACE_MS);
    const finish = () => {
      clearTimeout(killTimer);
      child.off("exit", finish);
      child.off("error", finish);
      resolve();
    };
    child.once("exit", finish);
    child.once("error", finish);
    // 時間切れとアプリの終了が重なっても、SIGTERM は一度だけ送る。
    if (!child.killed) {
      child.kill();
    }
  });
}

function run(cmd: string, args: string[], cwd: string, options: ExecOptions): Promise<RunResult> {
  return new Promise((resolve) => {
    const child = spawnChildProcess(cmd, args, {
      cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let spawnError: NodeJS.ErrnoException | null = null;
    let settled = false;
    const settle = (result: RunResult) => {
      if (!settled) {
        settled = true;
        resolve(result);
      }
    };

    // 時間切れなら止めて、失敗として返す。止めたことで先に close が来ても時間切れとして返す。
    // close は孫プロセスが出力を握っている間は来ないので、止まったところでも返す。
    let timedOut = false;
    const timeoutError = () => new Error(`${cmd} did not respond within ${options.timeoutMs}ms`);
    const timer =
      options.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            void killAndWait(child).then(() => {
              settle({ stdout: Buffer.concat(stdoutChunks), error: timeoutError() });
            });
          }, options.timeoutMs);

    child.stdin.on("error", (error: NodeJS.ErrnoException) => {
      // 入力を読み切る前にコマンドが終了すると EPIPE になる。成否は終了コードで決まるので
      // ここでは扱わない。それ以外の書き込み失敗はコマンドの失敗として返す。
      if (error.code !== "EPIPE") {
        spawnError ??= error;
      }
    });
    child.stdin.end(options.input);

    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      spawnError = error;
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks);
      if (timedOut) {
        settle({ stdout, error: timeoutError() });
        return;
      }
      if (spawnError || code !== 0) {
        // spawn は「コマンドが存在しない」と「cwd が存在しない」をどちらも
        // 同じ ENOENT で報告するため、cwd の存在を確認して区別する
        if (spawnError?.code === "ENOENT" && !fs.existsSync(cwd)) {
          const cwdError = new Error(`Working directory does not exist: ${cwd}`);
          Object.assign(cwdError, { cause: spawnError });
          settle({ stdout, error: cwdError });
          return;
        }
        const detail = Buffer.concat(stderrChunks).toString("utf-8").trim();
        const commandFailure = signal
          ? `${cmd} was terminated by ${signal}`
          : `${cmd} exited with code ${code ?? "unknown"}`;
        const nextError = new Error(detail || spawnError?.message || commandFailure);
        Object.assign(nextError, {
          code: spawnError?.code ?? code,
          cause: spawnError ?? undefined,
        });
        settle({ stdout, error: nextError });
        return;
      }
      settle({ stdout, error: null });
    });
  });
}
