import fs from "fs";
import path from "path";
import type { Result } from "../../../shared/result.js";
import { spawnChildProcess, spawnDetachedProcess } from "../../infra/exec.js";
import { resolveCommandPaths } from "../../infra/command-paths.js";
import { getYuruHome } from "../../yuru-paths.js";

const DOWNLOAD_FLAG = "--download";
const REPLACE_APP_FLAG = "--replace-app";

const UPDATE_LOG_FILE = "update.log";
const FAILURE_DETAIL_LINE_COUNT = 20;

interface UpdateCommandFailure {
  detail: string | undefined;
}

export interface YuruUpdateRunner {
  downloadApp(): Promise<Result<void, UpdateCommandFailure>>;
  startAppReplacement(): Promise<Result<void, UpdateCommandFailure>>;
}

export function createYuruUpdateRunner(cliPath: string): YuruUpdateRunner {
  const logPath = path.join(getYuruHome(), UPDATE_LOG_FILE);

  return {
    downloadApp: () =>
      runUpdateCommand({
        cliArgs: [cliPath, "latest", DOWNLOAD_FLAG],
        logPath,
        append: false,
        detached: false,
      }),
    startAppReplacement: () =>
      runUpdateCommand({
        cliArgs: [cliPath, "latest", REPLACE_APP_FLAG],
        logPath,
        append: true,
        detached: true,
      }),
  };
}

interface UpdateCommandOptions {
  cliArgs: string[];
  logPath: string;
  append: boolean;
  detached: boolean;
}

async function runUpdateCommand(
  options: UpdateCommandOptions,
): Promise<Result<void, UpdateCommandFailure>> {
  const { found, error } = await resolveCommandPaths(["node"]);
  const node = found.get("node");
  if (!node) {
    return createFailure(error?.message ?? "Node.js was not found in your login shell.");
  }

  let logFd: number;
  try {
    fs.mkdirSync(path.dirname(options.logPath), { recursive: true });
    logFd = fs.openSync(options.logPath, options.append ? "a" : "w");
  } catch (error) {
    return createFailure(error instanceof Error ? error.message : String(error));
  }

  const env = { ...process.env, PATH: node.pathEnv };
  const stdio: ["ignore", number, number] = ["ignore", logFd, logFd];
  try {
    if (options.detached) {
      try {
        await spawnDetachedProcess(node.path, options.cliArgs, { env, stdio });
      } catch (error) {
        return createFailure(error instanceof Error ? error.message : String(error));
      }
      return { ok: true, data: undefined };
    }

    const child = spawnChildProcess(node.path, options.cliArgs, { env, stdio });
    const exit = await new Promise<{ code: number | null; error: Error | null }>((resolve) => {
      let spawnError: Error | null = null;
      child.once("error", (error: Error) => {
        spawnError = error;
      });
      child.once("close", (code) => resolve({ code, error: spawnError }));
    });
    if (exit.error) {
      return createFailure(exit.error.message);
    }
    if (exit.code !== 0) {
      return createFailure(readLogTail(options.logPath));
    }
    return { ok: true, data: undefined };
  } finally {
    fs.closeSync(logFd);
  }
}

function createFailure(detail: string | undefined): Result<void, UpdateCommandFailure> {
  return { ok: false, error: { detail: detail || undefined } };
}

function readLogTail(logPath: string): string | undefined {
  let content: string;
  try {
    content = fs.readFileSync(logPath, "utf-8");
  } catch {
    return undefined;
  }

  const lines = content.split("\n").filter((line) => line.trim() !== "");
  return lines.slice(-FAILURE_DETAIL_LINE_COUNT).join("\n") || undefined;
}
