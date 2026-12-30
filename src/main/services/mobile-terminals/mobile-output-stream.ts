import type { ServerResponse } from "node:http";
import type { MobileOutputMessage } from "../../../shared/web/mobile-terminals.js";

const PING_INTERVAL_MS = 2_000;
const MAX_UNSENT_BYTES = 8 * 1024 * 1024;

export class MobileOutputStream {
  private readonly response: ServerResponse;
  private readonly pingTimer: ReturnType<typeof setInterval>;
  private pendingOutput: string[] | null = [];

  constructor(response: ServerResponse) {
    this.response = response;
    response.writeHead(200, {
      "Content-Type": "application/x-ndjson",
      "Cache-Control": "no-store",
    });
    response.flushHeaders();
    this.pingTimer = setInterval(() => {
      if (this.pendingOutput === null) {
        this.send({ kind: "ping", now: Date.now() });
      }
    }, PING_INTERVAL_MS);
    response.on("close", () => clearInterval(this.pingTimer));
  }

  sendScreen(screen: string): void {
    const data = [screen, ...(this.pendingOutput ?? [])].join("");
    this.pendingOutput = null;
    this.send({ kind: "screen", data, now: Date.now() });
  }

  sendOutput(data: string): void {
    if (this.pendingOutput !== null) {
      this.pendingOutput.push(data);
      return;
    }
    this.send({ kind: "output", data });
  }

  close(reason: "ended" | "replaced"): void {
    this.send({ kind: reason });
    clearInterval(this.pingTimer);
    this.response.end();
  }

  private send(message: MobileOutputMessage): void {
    if (this.response.writableEnded || this.response.destroyed) {
      return;
    }
    if (this.response.writableLength > MAX_UNSENT_BYTES) {
      this.response.destroy();
      return;
    }
    this.response.write(`${JSON.stringify(message)}\n`);
  }
}
