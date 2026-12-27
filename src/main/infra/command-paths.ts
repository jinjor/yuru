import os from "os";
import { spawnChildProcess } from "./exec.js";

const RESOLVE_TIMEOUT_MS = 10_000;
const SENTINEL = "yuru-resolved";

export interface ResolvedCommand {
  path: string;
  pathEnv: string;
}

interface ResolvedCommands {
  found: Map<string, ResolvedCommand>;
  error: Error | null;
}

export function createCommandEnv(command: ResolvedCommand): NodeJS.ProcessEnv {
  return { ...process.env, PATH: command.pathEnv };
}

export async function resolveCommandPaths(commands: readonly string[]): Promise<ResolvedCommands> {
  const run = await runLoginShell(buildResolveScript(commands));
  const lines = run.output
    .split("\n")
    .slice(0, -1)
    .map((line) => line.trimEnd());
  const pathEnv = lines
    .map((line) => line.split("\t"))
    .find((fields) => fields[0] === "env" && fields[1] === "PATH")?.[2];

  const found = new Map<string, ResolvedCommand>();
  if (pathEnv !== undefined) {
    for (const line of lines) {
      const [kind, name, value] = line.split("\t");
      if (kind === "cmd" && commands.includes(name) && value?.startsWith("/")) {
        found.set(name, { path: value, pathEnv });
      }
    }
  }
  return { found, error: run.error ?? findIncompleteOutputError(lines, pathEnv) };
}

function findIncompleteOutputError(
  lines: readonly string[],
  pathEnv: string | undefined,
): Error | null {
  if (!lines.includes(SENTINEL)) {
    return new Error("login shell exited before resolving commands");
  }
  if (pathEnv === undefined) {
    return new Error("login shell did not report PATH");
  }
  return null;
}

function buildResolveScript(commands: readonly string[]): string {
  const list = commands.map((command) => `'${command.replace(/'/g, "'\\''")}'`).join(" ");
  return [
    `printf 'env\\tPATH\\t%s\\n' "$PATH"`,
    `for c in ${list}; do p=$(command -v "$c") && printf 'cmd\\t%s\\t%s\\n' "$c" "$p"; done`,
    `printf '${SENTINEL}\\n'`,
  ].join("; ");
}

interface LoginShellRun {
  output: string;
  error: Error | null;
}

function runLoginShell(script: string): Promise<LoginShellRun> {
  const shell = process.env.SHELL || os.userInfo().shell || "sh";
  return new Promise((resolve) => {
    const child = spawnChildProcess(shell, ["-i", "-l", "-c", script], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    const finish = (error: Error | null): void => {
      clearTimeout(timer);
      resolve({ output: Buffer.concat(chunks).toString("utf-8"), error });
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`${shell} did not respond within ${RESOLVE_TIMEOUT_MS}ms`));
    }, RESOLVE_TIMEOUT_MS);
    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    child.on("error", (error) => {
      finish(error);
    });
    child.on("close", () => {
      finish(null);
    });
  });
}
