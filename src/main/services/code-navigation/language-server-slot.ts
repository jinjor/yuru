import {
  LanguageServer,
  LanguageServerStoppedError,
} from "../../infra/language-server/language-server.js";
import type { Language } from "./language.js";

interface RunningServer {
  key: string;
  languageServer: LanguageServer;
}

export class LanguageServerSlot {
  private readonly idleTimeoutMs: number;
  private running: RunningServer | null = null;
  private readonly stopping = new Set<Promise<void>>();
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private isClosed = false;

  constructor(idleTimeoutMs: number) {
    this.idleTimeoutMs = idleTimeoutMs;
  }

  acquire(language: Language, rootPath: string): LanguageServer {
    if (this.isClosed) {
      throw new LanguageServerStoppedError();
    }
    const key = JSON.stringify([language.id, rootPath]);
    if (
      this.running &&
      (this.running.key !== key || this.running.languageServer.needsReplacement())
    ) {
      void this.stopRunning();
    }
    this.running ??= {
      key,
      languageServer: new LanguageServer(language.getServerCommand(), rootPath),
    };
    this.restartIdleTimer();
    return this.running.languageServer;
  }

  async close(): Promise<void> {
    this.isClosed = true;
    await this.stopRunning();
    await Promise.all(this.stopping);
  }

  private async stopRunning(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const running = this.running;
    this.running = null;
    if (!running) {
      return;
    }
    const task = running.languageServer.stop().finally(() => {
      this.stopping.delete(task);
    });
    this.stopping.add(task);
    await task;
  }

  private restartIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }
    this.idleTimer = setTimeout(() => {
      void this.stopRunning();
    }, this.idleTimeoutMs);
  }
}
