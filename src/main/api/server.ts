import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import type { Result } from "../../shared/result.js";
import { AGENT_IDS, type AgentId } from "../../shared/agents.js";
import { isErrnoException } from "../infra/errno.js";
import { getYuruHome } from "../yuru-paths.js";

interface ApiRequest {
  command: string;
  args: Record<string, unknown>;
}

type ApiRequestHandler = (
  request: ApiRequest,
) => Result<unknown, { message: string }> | Promise<Result<unknown, { message: string }>>;

export interface ApiServer {
  socketPath: string;
  stop(): Promise<void>;
}

// yuru CLI から始める session。topicId は CLI を動かした topic の session の端末から届く
// (YURU_TOPIC_ID)。届かなければ、repoPath か worktreePath の repo に新しい topic を作る。
interface ApiSessionRequest {
  topicId: string | null;
  repoPath: string | null;
  worktreePath: string | null;
  provider: AgentId;
  initialPrompt?: string;
  model?: string;
}

interface ApiService {
  // topicId は CLI を動かした topic の session の端末から届く。作った worktree はその topic に紐づく。
  createTaskWorktree(
    topicId: string | null,
    repoPath: string,
    branchName: string,
  ): Promise<Result<{ worktreePath: string; branchName: string }, { message: string }>>;
  createSession(
    request: ApiSessionRequest,
  ): Promise<Result<{ topicId: string; provider: AgentId }, { message: string }>>;
}

interface StartApiServerOptions {
  socketPath?: string;
  handleRequest?: ApiRequestHandler;
  // ハンドラが投げた想定外の例外。記録は呼び出し側が持つ。
  onError?: (error: unknown) => void;
}

// CLI は失敗のメッセージを表示するだけなので、メッセージだけを返す。
function fail(message: string): Result<never, { message: string }> {
  return {
    ok: false,
    error: { message },
  };
}

function isAgentId(value: unknown): value is AgentId {
  return AGENT_IDS.some((provider) => provider === value);
}

function isOptionalNonEmptyString(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && value.length > 0);
}

function isOptionalAbsolutePath(value: unknown): value is string | undefined {
  return value === undefined || (typeof value === "string" && path.isAbsolute(value));
}

function parseRequest(line: string): Result<ApiRequest, { message: string }> {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return fail("Invalid JSON request.");
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return fail("Request must be a JSON object.");
  }

  const request = value as { command?: unknown; args?: unknown };
  if (typeof request.command !== "string") {
    return fail("Request command must be a string.");
  }
  if (!request.args || typeof request.args !== "object" || Array.isArray(request.args)) {
    return fail("Request args must be a JSON object.");
  }

  return {
    ok: true,
    data: {
      command: request.command,
      args: request.args as Record<string, unknown>,
    },
  };
}

export function getApiSocketPath(): string {
  return path.join(getYuruHome(), "run", `${process.pid}.sock`);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (isErrnoException(error) && error.code === "ESRCH") {
      return false;
    }
    if (isErrnoException(error) && error.code === "EPERM") {
      return true;
    }
    throw error;
  }
}

async function cleanupStaleApiSockets(runDir: string): Promise<void> {
  const entries = await fs.promises.readdir(runDir, { withFileTypes: true });
  for (const entry of entries) {
    const match = /^([1-9]\d*)\.sock$/.exec(entry.name);
    if (!match || entry.isDirectory()) {
      continue;
    }

    const pid = Number(match[1]);
    if (!Number.isSafeInteger(pid) || pid > 0x7fffffff || pid === process.pid) {
      continue;
    }
    if (!isProcessAlive(pid)) {
      await fs.promises.rm(path.join(runDir, entry.name), { force: true });
    }
  }
}

function handleApiRequest(request: ApiRequest): Result<unknown, { message: string }> {
  if (request.command === "ping") {
    return {
      ok: true,
      data: "pong",
    };
  }

  return fail(`Unknown command: ${request.command}`);
}

export function createApiRequestHandler(service: ApiService): ApiRequestHandler {
  return (request) => {
    if (request.command === "worktree.create") {
      const { repoPath, branchName, topicId } = request.args;
      if (
        typeof repoPath !== "string" ||
        !path.isAbsolute(repoPath) ||
        typeof branchName !== "string" ||
        !isOptionalNonEmptyString(topicId)
      ) {
        return fail(
          "worktree.create requires an absolute string repoPath, a string branchName, and an optional non-empty string topicId argument.",
        );
      }
      return service.createTaskWorktree(topicId ?? null, repoPath, branchName);
    }

    if (request.command === "session.create") {
      const { topicId, repoPath, worktreePath, provider, prompt, model } = request.args;
      if (
        !isOptionalNonEmptyString(topicId) ||
        !isOptionalAbsolutePath(repoPath) ||
        !isOptionalAbsolutePath(worktreePath) ||
        (topicId === undefined && repoPath === undefined && worktreePath === undefined) ||
        !isAgentId(provider) ||
        (prompt !== undefined && typeof prompt !== "string") ||
        !isOptionalNonEmptyString(model)
      ) {
        return fail(
          "session.create requires a supported provider, at least one of a non-empty string topicId, an absolute string repoPath, or an absolute string worktreePath, an optional string prompt, and an optional non-empty string model.",
        );
      }
      return service.createSession({
        topicId: topicId ?? null,
        repoPath: repoPath ?? null,
        worktreePath: worktreePath ?? null,
        provider,
        initialPrompt: prompt,
        model,
      });
    }

    return handleApiRequest(request);
  };
}

function closeServer(server: net.Server, sockets: ReadonlySet<net.Socket>): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
    for (const socket of sockets) {
      socket.destroy();
    }
  });
}

export async function startApiServer(options: StartApiServerOptions = {}): Promise<ApiServer> {
  const socketPath = options.socketPath ?? getApiSocketPath();
  const handleRequest = options.handleRequest ?? handleApiRequest;
  const sockets = new Set<net.Socket>();
  const runDir = path.dirname(socketPath);

  await fs.promises.mkdir(runDir, { recursive: true });
  await cleanupStaleApiSockets(runDir);
  // PID reuse can leave this process with the same path as an older crashed
  // instance. Live instances use other PID-based paths and were preserved above.
  await fs.promises.rm(socketPath, { force: true });

  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");

    let input = "";
    let handled = false;

    socket.on("data", (chunk) => {
      if (handled) {
        return;
      }
      input += chunk;
      const newlineIndex = input.indexOf("\n");
      if (newlineIndex === -1) {
        return;
      }

      handled = true;
      socket.pause();
      const parsed = parseRequest(input.slice(0, newlineIndex));
      if (!parsed.ok) {
        socket.end(`${JSON.stringify(parsed)}\n`);
        return;
      }
      const request = parsed.data;

      // ハンドラが同期的に投げても下の catch で受けるよう、promise の中で呼ぶ。
      void Promise.resolve()
        .then(() => handleRequest(request))
        .catch((error: unknown) => {
          options.onError?.(error);
          return fail(error instanceof Error ? error.message : String(error));
        })
        .then((response) => {
          socket.end(`${JSON.stringify(response)}\n`);
        });
    });
    socket.on("close", () => {
      sockets.delete(socket);
    });
    socket.on("error", (error) => {
      console.warn("[Yuru] API client connection failed", error);
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const handleListenError = (error: Error) => {
        reject(error);
      };
      server.once("error", handleListenError);
      server.listen(socketPath, () => {
        server.off("error", handleListenError);
        resolve();
      });
    });
    await fs.promises.chmod(socketPath, 0o600);
  } catch (error) {
    if (server.listening) {
      await closeServer(server, sockets);
    }
    await fs.promises.rm(socketPath, { force: true });
    throw error;
  }

  let stopped = false;
  return {
    socketPath,
    async stop() {
      if (stopped) {
        return;
      }
      stopped = true;
      try {
        await closeServer(server, sockets);
      } finally {
        await fs.promises.rm(socketPath, { force: true });
      }
    },
  };
}
