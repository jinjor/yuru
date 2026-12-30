import { randomBytes } from "node:crypto";
import type { TerminalSize } from "../../../shared/web/mobile-terminals.js";
import type { TerminalRuntimeId } from "../../../shared/terminal-runtimes.js";
import type { MobileOutputStream } from "./mobile-output-stream.js";
import { isSameSecret } from "./secret.js";

export class MobileConnection {
  private readonly id = randomBytes(8).toString("hex");
  private readonly token = randomBytes(32).toString("base64url");
  private readonly terminalRuntimeId: TerminalRuntimeId;
  private size: TerminalSize;
  private mobileOutputStream: MobileOutputStream | null = null;
  private lastInput: Promise<void> = Promise.resolve();
  private ended = false;

  constructor(terminalRuntimeId: TerminalRuntimeId, size: TerminalSize) {
    this.terminalRuntimeId = terminalRuntimeId;
    this.size = size;
  }

  getId(): string {
    return this.id;
  }

  getToken(): string {
    return this.token;
  }

  getTerminalRuntimeId(): TerminalRuntimeId {
    return this.terminalRuntimeId;
  }

  getSize(): TerminalSize {
    return this.size;
  }

  setSize(size: TerminalSize): void {
    this.size = size;
  }

  hasToken(token: string): boolean {
    return isSameSecret(token, this.token);
  }

  replaceOutputStream(mobileOutputStream: MobileOutputStream): void {
    this.mobileOutputStream?.close("replaced");
    this.mobileOutputStream = mobileOutputStream;
  }

  sendOutput(data: string): void {
    this.mobileOutputStream?.sendOutput(data);
  }

  runInput(write: () => Promise<void>): Promise<void> {
    const input = this.lastInput.then(async () => {
      if (!this.ended) {
        await write();
      }
    });
    this.lastInput = input.catch(() => undefined);
    return input;
  }

  end(): void {
    this.ended = true;
    this.mobileOutputStream?.close("ended");
    this.mobileOutputStream = null;
  }
}
