import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { Compile } from "typebox/compile";
import type { Result } from "../../shared/result.js";
import { isErrnoException } from "../infra/errno.js";
import { getYuruHome } from "../yuru-paths.js";
import {
  ApiRequestSchema,
  failApiRequest,
  type ApiRequest,
  type ApiRequestHandler,
} from "./protocol.js";

export interface ApiServer {
  socketPath: string;
  stop(): Promise<void>;
}

interface StartApiServerOptions {
  socketPath?: string;
  handleRequest?: ApiRequestHandler;
  // ハンドラが投げた想定外の例外。記録は呼び出し側が持つ。
  onError?: (error: unknown) => void;
}

const apiRequestValidator = Compile(ApiRequestSchema);

function handleDefaultRequest(request: ApiRequest): Result<unknown, { message: string }> {
  if (request.command === "ping") {
    return {
      ok: true,
      data: "pong",
    };
  }
  return failApiRequest(`Unknown command: ${request.command}`);
}

function parseRequest(line: string): Result<ApiRequest, { message: string }> {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return failApiRequest("Invalid JSON request.");
  }

  if (!apiRequestValidator.Check(value)) {
    return failApiRequest("Request must be a JSON object with string command and object args.");
  }

  return { ok: true, data: value };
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
  const handleRequest = options.handleRequest ?? handleDefaultRequest;
  const sockets = new Set<net.Socket>();
  const runDir = path.dirname(socketPath);

  await fs.promises.mkdir(runDir, { recursive: true });
  await cleanupStaleApiSockets(runDir);
  // PID の再利用により、過去にクラッシュしたインスタンスと同じパスになることがある。
  // 稼働中インスタンスは別 PID のパスを使っており、上の掃除で残している。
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
          return failApiRequest(error instanceof Error ? error.message : String(error));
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
