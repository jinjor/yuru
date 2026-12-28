import {
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "child_process";
import fs from "fs";
import { pipeline } from "stream/promises";

const runningChildProcesses = new Set<ChildProcess>();
const KILL_GRACE_MS = 2_000;

interface ExecOptions {
  input?: Buffer;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

interface ChildProcessOptions {
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

// 標準入出力を 3 つともパイプでつないだ子プロセス。
export type PipedChildProcess = ChildProcessWithoutNullStreams;

interface RunResult {
  stdout: Buffer;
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

export async function execAllowingFailure(
  cmd: string,
  args: string[],
  cwd: string,
  options: ExecOptions = {},
): Promise<{ stdout: string; error: Error | null }> {
  const { stdout, error } = await run(cmd, args, cwd, options);
  return { stdout: stdout.toString("utf-8"), error };
}

export function isExitCode(error: unknown, code: number): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}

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
        child.stdin.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code !== "EPIPE") {
            reject(error);
          }
        });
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

export function killAndWait(child: ChildProcess): Promise<void> {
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
