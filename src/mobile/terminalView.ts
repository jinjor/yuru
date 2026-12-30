import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { MOBILE_ROWS, type TerminalSize } from "../shared/web/mobile-terminals";

const MIN_COLS = 20;

export class TerminalView {
  private readonly viewport: HTMLElement;
  private readonly term: Terminal;
  private readonly fitAddon = new FitAddon();
  private lastEnd = 0;

  constructor(viewport: HTMLElement) {
    this.viewport = viewport;
    const surface = document.createElement("div");
    surface.className = "terminal-surface";
    surface.inert = true;
    viewport.append(surface);
    this.term = new Terminal({
      fontSize: 12,
      fontFamily: "Menlo, Monaco, monospace",
      scrollback: 0,
      theme: { background: "#0f141c", foreground: "#d8e1ef" },
    });
    this.term.loadAddon(this.fitAddon);
    this.term.open(surface);
    this.term.onRender(() => this.revealEnd());
  }

  fit(): TerminalSize {
    const cols = Math.max(this.fitAddon.proposeDimensions()?.cols ?? 0, MIN_COLS);
    this.term.resize(cols, MOBILE_ROWS);
    return { cols, rows: MOBILE_ROWS };
  }

  showScreen(data: string): void {
    this.term.reset();
    this.term.write(data);
  }

  write(data: string): void {
    this.term.write(data);
  }

  revealEnd(): void {
    const end = this.viewport.scrollHeight - this.viewport.clientHeight;
    if (this.viewport.scrollTop >= Math.min(this.lastEnd, end) - 1) {
      this.viewport.scrollTop = end;
    }
    this.lastEnd = end;
  }
}
