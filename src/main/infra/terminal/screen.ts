import * as serializeModule from "@xterm/addon-serialize";
import * as headlessModule from "@xterm/headless";

function resolveCjsModule<T>(module: T): T {
  return (module as { default?: T }).default ?? module;
}

const { Terminal } = resolveCjsModule(headlessModule);
const { SerializeAddon } = resolveCjsModule(serializeModule);
type Terminal = InstanceType<typeof Terminal>;
type SerializeAddon = InstanceType<typeof SerializeAddon>;

export class TerminalScreen {
  private readonly terminal: Terminal;
  private readonly serializeAddon: SerializeAddon;
  private title = "";

  constructor(cols: number, rows: number) {
    this.terminal = new Terminal({ cols, rows, scrollback: 4000 });
    this.serializeAddon = new SerializeAddon();
    this.terminal.loadAddon(this.serializeAddon);
    this.terminal.onTitleChange((title) => {
      this.title = title;
    });
  }

  write(data: string): void {
    this.terminal.write(data);
  }

  resize(cols: number, rows: number): void {
    this.terminal.resize(cols, rows);
  }

  clearScrollback(): Promise<void> {
    return new Promise((resolve) => this.terminal.write("\x1b[3J", resolve));
  }

  getTitle(): string {
    return this.title;
  }

  getVisibleText(): string {
    const buffer = this.terminal.buffer.active;
    const lines: string[] = [];
    for (let row = 0; row < this.terminal.rows; row += 1) {
      const line = buffer.getLine(buffer.baseY + row);
      const text = line?.translateToString(false) ?? "";
      if (line?.isWrapped && lines.length > 0) {
        lines[lines.length - 1] += text;
      } else {
        lines.push(text);
      }
    }
    return lines.map((line) => line.trimEnd()).join("\n");
  }

  serialize(): Promise<string> {
    return new Promise((resolve) => {
      const mouseModes = new Map([
        [1006, false],
        [1016, false],
      ]);
      const listener = this.terminal.onData((data) => {
        const report = data.startsWith("\x1b[?")
          ? /^(1006|1016);([12])\$y$/.exec(data.slice(3))
          : null;
        if (report) {
          mouseModes.set(Number(report[1]), report[2] === "1");
        }
      });
      this.terminal.write("\x1b[?1006$p\x1b[?1016$p", () => {
        listener.dispose();
        const mouseEncoding = [...mouseModes]
          .filter(([, enabled]) => enabled)
          .map(([mode]) => `\x1b[?${mode}h`)
          .join("");
        resolve(this.serializeAddon.serialize() + mouseEncoding);
      });
    });
  }

  dispose(): void {
    this.terminal.dispose();
  }
}
