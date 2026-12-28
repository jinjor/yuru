import {
  LanguageServer,
  LanguageServerStoppedError,
} from "../../infra/language-server/language-server.js";
import type { Language } from "./language.js";

interface RunningServer {
  key: string;
  languageServer: LanguageServer;
}

// 解析サーバーの置き場所。使うのは 1 つだけで、別の言語や場所のものが要るときは入れ替える。
// しばらく使わなければ止める。
export class LanguageServerSlot {
  private readonly idleTimeoutMs: number;
  private running: RunningServer | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private isClosed = false;

  constructor(idleTimeoutMs: number) {
    this.idleTimeoutMs = idleTimeoutMs;
  }

  // rootPath を開いたサーバーを、無ければ起動して返す。利用者の操作のたびに呼び、使わなく
  // なってからの時間はここから数える。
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

  // 動いているサーバーを止め、以後は起動しない。
  async close(): Promise<void> {
    this.isClosed = true;
    await this.stopRunning();
  }

  private async stopRunning(): Promise<void> {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const running = this.running;
    this.running = null;
    await running?.languageServer.stop();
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
