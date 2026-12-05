import * as pty from "node-pty";
import { TerminalScreen } from "./screen.js";
import { submitTerminalInput, type SubmitTerminalInputOptions } from "./terminal-input.js";

interface TerminalSpawnOptions {
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

// PTY で起動したプロセスと、その出力を解釈した画面。何のプロセスを何のために動かして
// いるかは知らない。
export class PtyTerminal {
  private readonly proc: pty.IPty;
  private readonly terminalScreen: TerminalScreen;
  private exited = false;
  private killRequested = false;

  constructor(command: string, args: string[], options: TerminalSpawnOptions) {
    this.proc = pty.spawn(command, args, {
      name: "xterm-256color",
      cols: options.cols,
      rows: options.rows,
      cwd: options.cwd,
      env: options.env,
    });
    this.terminalScreen = new TerminalScreen(options.cols, options.rows);
    // 使う側が後から登録するリスナーより先に、画面への書き込みと終了の記録を済ませる。
    this.proc.onData((data) => {
      this.terminalScreen.write(data);
    });
    this.proc.onExit(() => {
      this.exited = true;
      this.terminalScreen.dispose();
    });
  }

  getPid(): number {
    return this.proc.pid;
  }

  hasExited(): boolean {
    return this.exited;
  }

  // kill を呼んだことがあるか。終了が、使う側が止めたものかどうかを見分けるのに使う。
  wasKillRequested(): boolean {
    return this.killRequested;
  }

  onData(listener: (data: string) => void): pty.IDisposable {
    return this.proc.onData(listener);
  }

  onExit(listener: (event: { exitCode: number; signal?: number }) => void): pty.IDisposable {
    return this.proc.onExit(listener);
  }

  write(data: string | Buffer): void {
    this.proc.write(data);
  }

  // 入力を送信する。node-pty は終了したプロセスへの書き込みで例外を投げるので、終了した
  // あとの書き込みは捨てる。
  submitInput(input: string, options?: SubmitTerminalInputOptions): Promise<boolean> {
    return submitTerminalInput(
      {
        write: (data) => {
          if (!this.exited) {
            this.proc.write(data);
          }
        },
      },
      input,
      options,
    );
  }

  resize(cols: number, rows: number): void {
    this.proc.resize(cols, rows);
    this.terminalScreen.resize(cols, rows);
  }

  kill(signal?: string): void {
    this.killRequested = true;
    this.proc.kill(signal);
  }

  serializeScreen(): Promise<string> {
    return this.terminalScreen.serialize();
  }

  getTitle(): string {
    return this.terminalScreen.getTitle();
  }

  getVisibleText(): string {
    return this.terminalScreen.getVisibleText();
  }
}
