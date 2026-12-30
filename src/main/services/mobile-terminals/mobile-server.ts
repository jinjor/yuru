import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import path from "node:path";
import type { TSchema } from "typebox";
import { Compile, type Validator } from "typebox/compile";
import {
  MobileInputRequest,
  MobileOutputRequest,
  MobilePairRequest,
  type MobilePairResponse,
  type TerminalSize,
} from "../../../shared/web/mobile-terminals.js";
import { isErrnoException } from "../../infra/errno.js";
import type { MobileConnection } from "./mobile-connection.js";
import { MobileOutputStream } from "./mobile-output-stream.js";

const PREFERRED_PORT = 47823;
const MAX_BODY_BYTES = 256 * 1024;
const STOP_GRACE_MS = 500;
const COOKIE_PREFIX = "yuru_mobile_";
const TERMINAL_PATH = /^\/terminals\/([0-9a-f]+)\/(output|input)?$/;

const CONTENT_TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};

const PAGE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

const pairRequestValidator = Compile(MobilePairRequest);
const outputRequestValidator = Compile(MobileOutputRequest);
const inputRequestValidator = Compile(MobileInputRequest);

interface PageFile {
  contentType: string;
  content: Buffer;
}

interface MobileRequests {
  pairMobile(request: MobilePairRequest): MobileConnection | null;
  findConnection(connectionId: string): MobileConnection | null;
  openOutput(
    mobileConnection: MobileConnection,
    size: TerminalSize,
    mobileOutputStream: MobileOutputStream,
  ): Promise<void>;
  acceptInput(mobileConnection: MobileConnection, request: MobileInputRequest): boolean;
  recordError(error: unknown): void;
}

export class MobileServer {
  private readonly server: https.Server;
  private readonly pageFiles: ReadonlyMap<string, PageFile>;
  private readonly requests: MobileRequests;
  private host = "";

  constructor(
    certificate: string,
    pageFiles: ReadonlyMap<string, PageFile>,
    requests: MobileRequests,
  ) {
    this.pageFiles = pageFiles;
    this.requests = requests;
    this.server = https.createServer(
      { key: certificate, cert: certificate },
      (request, response) => {
        this.handleRequest(request, response).catch((error: unknown) => {
          response.destroy();
          this.requests.recordError(error);
        });
      },
    );
  }

  async listen(address: string): Promise<void> {
    try {
      await this.listenOnPort(address, PREFERRED_PORT);
    } catch (error) {
      if (!isErrnoException(error) || error.code !== "EADDRINUSE") {
        throw error;
      }
      await this.listenOnPort(address, 0);
    }
    this.host = `${address}:${(this.server.address() as AddressInfo).port}`;
  }

  getOrigin(): string {
    return `https://${this.host}`;
  }

  async stop(): Promise<void> {
    const closed = new Promise<void>((resolve) => {
      this.server.close(() => resolve());
    });
    this.server.closeIdleConnections();
    const timer = setTimeout(() => this.server.closeAllConnections(), STOP_GRACE_MS);
    await closed;
    clearTimeout(timer);
  }

  private listenOnPort(address: string, port: number): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(port, address, () => {
        this.server.off("error", reject);
        resolve();
      });
    });
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (request.headers.host !== this.host) {
      sendJson(response, 421);
      return;
    }
    const url = new URL(request.url ?? "/", this.getOrigin());
    const terminalPath = TERMINAL_PATH.exec(url.pathname);
    if (request.method === "GET" && terminalPath?.[2] !== "output") {
      this.sendPageFile(response, terminalPath ? "/" : url.pathname);
      return;
    }
    if (request.method === "POST" && request.headers.origin !== this.getOrigin()) {
      sendJson(response, 403);
      return;
    }
    if (request.method === "POST" && url.pathname === "/pair") {
      await this.pair(request, response);
      return;
    }
    if (!terminalPath) {
      sendJson(response, 404);
      return;
    }
    const mobileConnection = this.authorize(request, terminalPath[1]);
    if (!mobileConnection) {
      sendJson(response, 401);
      return;
    }
    if (request.method === "GET") {
      await this.openOutput(mobileConnection, url, response);
      return;
    }
    if (request.method === "POST" && terminalPath[2] === "input") {
      await this.acceptInput(mobileConnection, request, response);
      return;
    }
    sendJson(response, 405);
  }

  private sendPageFile(response: ServerResponse, pathname: string): void {
    const file = this.pageFiles.get(pathname);
    if (!file) {
      sendJson(response, 404);
      return;
    }
    response.writeHead(200, { ...PAGE_HEADERS, "Content-Type": file.contentType });
    response.end(file.content);
  }

  private async pair(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const body = await readJson(request, pairRequestValidator);
    if (body === null) {
      sendJson(response, 400);
      return;
    }
    const mobileConnection = this.requests.pairMobile(body as MobilePairRequest);
    if (!mobileConnection) {
      sendJson(response, 401);
      return;
    }
    const connectionId = mobileConnection.getId();
    response.setHeader(
      "Set-Cookie",
      `${COOKIE_PREFIX}${connectionId}=${mobileConnection.getToken()}; Path=/terminals/${connectionId}/; HttpOnly; Secure; SameSite=Strict`,
    );
    sendJson(response, 200, { connectionId } satisfies MobilePairResponse);
  }

  private authorize(request: IncomingMessage, connectionId: string): MobileConnection | null {
    const token = readCookie(request, `${COOKIE_PREFIX}${connectionId}`);
    const mobileConnection = this.requests.findConnection(connectionId);
    return token !== null && mobileConnection?.hasToken(token) ? mobileConnection : null;
  }

  private async openOutput(
    mobileConnection: MobileConnection,
    url: URL,
    response: ServerResponse,
  ): Promise<void> {
    const size = {
      cols: Number(url.searchParams.get("cols")),
      rows: Number(url.searchParams.get("rows")),
    };
    if (!outputRequestValidator.Check(size)) {
      sendJson(response, 400);
      return;
    }
    await this.requests.openOutput(mobileConnection, size, new MobileOutputStream(response));
  }

  private async acceptInput(
    mobileConnection: MobileConnection,
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    const body = await readJson(request, inputRequestValidator);
    if (body === null) {
      sendJson(response, 400);
      return;
    }
    const accepted = this.requests.acceptInput(mobileConnection, body as MobileInputRequest);
    sendJson(response, accepted ? 200 : 409);
  }
}

export async function loadPageFiles(directory: string): Promise<ReadonlyMap<string, PageFile>> {
  const files = new Map<string, PageFile>();
  const entries = await fs.promises.readdir(directory, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const contentType = CONTENT_TYPES[path.extname(entry.name)];
    if (!entry.isFile() || contentType === undefined) {
      continue;
    }
    const filePath = path.join(entry.parentPath, entry.name);
    const relativePath = path.relative(directory, filePath);
    files.set(relativePath === "index.html" ? "/" : `/${relativePath}`, {
      contentType,
      content: await fs.promises.readFile(filePath),
    });
  }
  return files;
}

function sendJson(response: ServerResponse, status: number, body: object = {}): void {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(body));
}

function readCookie(request: IncomingMessage, name: string): string | null {
  for (const cookie of (request.headers.cookie ?? "").split(";")) {
    const [cookieName, value] = cookie.trim().split("=");
    if (cookieName === name && value !== undefined) {
      return value;
    }
  }
  return null;
}

async function readJson<T extends TSchema>(
  request: IncomingMessage,
  validator: Validator<Record<string, never>, T>,
): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) {
      return null;
    }
    chunks.push(chunk);
  }
  const body = parseJson(Buffer.concat(chunks).toString("utf-8"));
  return validator.Check(body) ? body : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) {
      return null;
    }
    throw error;
  }
}
