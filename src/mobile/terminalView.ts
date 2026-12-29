import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import type { TerminalSize } from "../shared/mobile-terminals";

const MIN_COLS = 20;
const MIN_ROWS = 5;

export class TerminalView {
  private readonly viewport: HTMLElement;
  private readonly surface: HTMLElement;
  private readonly term: Terminal;
  private readonly fitAddon = new FitAddon();
  private readonly onScrollKeys: (keys: string) => void;
  private forwardsKeys = false;

  constructor(viewport: HTMLElement, onScrollKeys: (keys: string) => void) {
    this.viewport = viewport;
    this.onScrollKeys = onScrollKeys;
    this.surface = document.createElement("div");
    this.surface.className = "terminal-surface";
    this.surface.inert = true;
    viewport.append(this.surface);
    this.term = new Terminal({
      fontSize: 12,
      fontFamily: "Menlo, Monaco, monospace",
      scrollback: 4000,
      theme: { background: "#0f141c", foreground: "#d8e1ef" },
    });
    this.term.loadAddon(this.fitAddon);
    this.term.open(this.surface);
    this.term.onData((keys) => {
      if (this.forwardsKeys) {
        this.onScrollKeys(keys);
      }
    });
    this.term.onWriteParsed(() => this.revealContent());
    this.scrollByTouch();
  }

  fit(height: number): TerminalSize {
    this.surface.style.height = `${height}px`;
    this.fitAddon.fit();
    if (this.term.cols < MIN_COLS || this.term.rows < MIN_ROWS) {
      this.term.resize(Math.max(this.term.cols, MIN_COLS), Math.max(this.term.rows, MIN_ROWS));
    }
    return { cols: this.term.cols, rows: this.term.rows };
  }

  showScreen(data: string): void {
    this.term.reset();
    this.term.write(data);
  }

  write(data: string): void {
    this.term.write(data);
  }

  revealContent(): void {
    const hiddenHeight = this.surface.offsetHeight - this.viewport.clientHeight;
    const rowHeight = this.surface.offsetHeight / this.term.rows;
    const contentHeight = this.countContentRows() * rowHeight;
    const offset = Math.min(contentHeight - this.viewport.clientHeight, hiddenHeight);
    this.surface.style.transform = `translateY(${-Math.max(offset, 0)}px)`;
  }

  private countContentRows(): number {
    const buffer = this.term.buffer.active;
    for (let row = this.term.rows; row > 0; row -= 1) {
      const line = buffer.getLine(buffer.viewportY + row - 1);
      if (line && line.translateToString(true).trim() !== "") {
        return row;
      }
    }
    return 0;
  }

  private scrollByTouch(): void {
    let lastY: number | null = null;
    this.viewport.addEventListener("touchstart", (event) => {
      lastY = event.touches.length === 1 ? event.touches[0].clientY : null;
    });
    this.viewport.addEventListener(
      "touchmove",
      (event) => {
        event.preventDefault();
        if (lastY === null) {
          return;
        }
        const { clientX, clientY } = event.touches[0];
        const rowHeight = this.surface.offsetHeight / this.term.rows;
        const rows = Math.trunc((lastY - clientY) / rowHeight);
        if (rows !== 0) {
          lastY -= rows * rowHeight;
          this.scrollRows(rows, clientX, clientY);
        }
      },
      { passive: false },
    );
  }

  private scrollRows(rows: number, clientX: number, clientY: number): void {
    if (this.term.buffer.active.type === "normal" && this.term.modes.mouseTrackingMode === "none") {
      this.term.scrollLines(rows);
      this.revealContent();
      return;
    }
    this.forwardsKeys = true;
    try {
      this.term.element?.querySelector(".xterm-screen")?.dispatchEvent(
        new WheelEvent("wheel", {
          deltaY: rows,
          deltaMode: WheelEvent.DOM_DELTA_LINE,
          clientX,
          clientY,
          bubbles: true,
          cancelable: true,
        }),
      );
    } finally {
      this.forwardsKeys = false;
    }
  }
}
