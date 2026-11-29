import assert from "node:assert/strict";
import { test } from "vitest";

const { TerminalScreen } = await import("../../../../src/main/infra/terminal/screen.ts");
const { Terminal } = (await import("@xterm/headless")).default;

const COLS = 40;
const ROWS = 10;

type HeadlessTerminal = InstanceType<typeof Terminal>;

function bufferLines(terminal: HeadlessTerminal): string[] {
  const buffer = terminal.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) {
    lines.push(buffer.getLine(i)?.translateToString(true) ?? "");
  }
  return lines;
}

function writeAll(terminal: HeadlessTerminal, data: string): Promise<void> {
  return new Promise((resolve) => {
    terminal.write(data, resolve);
  });
}

// serialize の結果を同じサイズの端末に書き込み、画面が一致することを確認する。
async function assertRoundTrip(chunks: string[]): Promise<void> {
  const terminalScreen = new TerminalScreen(COLS, ROWS);
  const source = new Terminal({ cols: COLS, rows: ROWS });
  for (const chunk of chunks) {
    terminalScreen.write(chunk);
  }
  await writeAll(source, chunks.join(""));

  const restored = new Terminal({ cols: COLS, rows: ROWS });
  await writeAll(restored, await terminalScreen.serialize());

  assert.deepEqual(bufferLines(restored), bufferLines(source));
  assert.equal(restored.buffer.active.cursorX, source.buffer.active.cursorX);
  assert.equal(restored.buffer.active.cursorY, source.buffer.active.cursorY);

  terminalScreen.dispose();
  source.dispose();
  restored.dispose();
}

test("serialize restores plain output and cursor position", async () => {
  await assertRoundTrip(["one\r\ntwo\r\n", "\x1b[31mred\x1b[0m\r\n", "prompt> "]);
});

test("serialize restores a TUI-style repaint mid-frame", async () => {
  const chunks = ["header\r\nline a\r\nline b\r\nstatus"];
  for (let i = 0; i < 50; i++) {
    // synchronized update で 3 行を書き直す agent TUI 風のフレーム
    chunks.push(`\x1b[?2026h\x1b[2A\r\x1b[0Jline a ${i}\r\nline b ${i}\r\nstatus ${i}\x1b[?2026l`);
  }
  await assertRoundTrip(chunks);
});

test("serialize restores output that scrolled into scrollback", async () => {
  const chunks = [];
  for (let i = 0; i < ROWS * 3; i++) {
    chunks.push(`line ${i}\r\n`);
  }
  await assertRoundTrip(chunks);
});

test("serialize includes writes issued immediately before it", async () => {
  const terminalScreen = new TerminalScreen(COLS, ROWS);
  for (let i = 0; i < 1000; i++) {
    terminalScreen.write(`chunk ${i} `);
  }
  terminalScreen.write("END");
  const serialized = await terminalScreen.serialize();

  const restored = new Terminal({ cols: COLS, rows: ROWS });
  await writeAll(restored, serialized);
  const lines = bufferLines(restored).join("\n");
  assert.ok(lines.includes("chunk 999 END"), lines.slice(-200));

  terminalScreen.dispose();
  restored.dispose();
});

async function mouseModeReports(terminal: HeadlessTerminal): Promise<string[]> {
  const reports: string[] = [];
  const listener = terminal.onData((data) => reports.push(data));
  await writeAll(terminal, "\x1b[?1003$p\x1b[?1006$p\x1b[?1016$p");
  listener.dispose();
  return reports;
}

test("serialize preserves mouse tracking and encoding after mode changes and reset", async () => {
  const terminalScreen = new TerminalScreen(COLS, ROWS);
  const source = new Terminal({ cols: COLS, rows: ROWS });
  try {
    for (const modes of [
      "\x1b[?1049h\x1b[?1003h\x1b[?1006h",
      "\x1b[?1016h",
      "\x1b[?1016l",
      "\x1b[?1006h",
      "\x1bc",
    ]) {
      // Split escape sequences across writes, as real PTY chunks can be split.
      for (const char of modes) terminalScreen.write(char);
      await writeAll(source, modes);
      const restored = new Terminal({ cols: COLS, rows: ROWS });
      try {
        await writeAll(restored, await terminalScreen.serialize());
        assert.deepEqual(await mouseModeReports(restored), await mouseModeReports(source));
      } finally {
        restored.dispose();
      }
    }
  } finally {
    terminalScreen.dispose();
    source.dispose();
  }
});

test("simultaneous snapshots query the mouse encoding without changing the screen", async () => {
  const terminalScreen = new TerminalScreen(COLS, ROWS);
  try {
    terminalScreen.write("mouse screen\x1b[?1003h\x1b[?1006h");
    const snapshots = await Promise.all([terminalScreen.serialize(), terminalScreen.serialize()]);
    assert.equal(snapshots[0], snapshots[1]);
    assert.equal(terminalScreen.getVisibleText().trimEnd(), "mouse screen");
    assert.ok(snapshots[0].includes("\x1b[?1006h"));
  } finally {
    terminalScreen.dispose();
  }
});

test("tracks the latest OSC terminal title", async () => {
  const terminalScreen = new TerminalScreen(COLS, ROWS);
  terminalScreen.write("\x1b]0;codex-permission-dot\x07");
  terminalScreen.write("\x1b]0;[ ! ] Action Required | codex-permission-dot\x07");
  await terminalScreen.serialize();

  assert.equal(terminalScreen.getTitle(), "[ ! ] Action Required | codex-permission-dot");

  terminalScreen.dispose();
});

test("visible text reflects repaints and excludes scrollback", async () => {
  const terminalScreen = new TerminalScreen(COLS, ROWS);
  terminalScreen.write("old picker footer\r\n");
  for (let row = 0; row < ROWS; row += 1) {
    terminalScreen.write(`working ${row}\r\n`);
  }
  await terminalScreen.serialize();
  assert.ok(!terminalScreen.getVisibleText().includes("old picker footer"));
  assert.ok(terminalScreen.getVisibleText().includes("working 9"));

  terminalScreen.write("\x1b[H\x1b[2J❭ 1 Yes\r\n  2 No\r\n↑↓ select · ↵ confirm · esc cancel");
  await terminalScreen.serialize();
  assert.equal(
    terminalScreen.getVisibleText().trimEnd(),
    "❭ 1 Yes\n  2 No\n↑↓ select · ↵ confirm · esc cancel",
  );
  terminalScreen.dispose();
});

test("visible text joins picker footers wrapped in a narrow terminal", async () => {
  const terminalScreen = new TerminalScreen(COLS, ROWS);
  const footer = "↑↓ select · ←→ reasoning effort · ↵ confirm · esc cancel";
  terminalScreen.write(`❭ SWE-2 High\r\n${footer}`);
  await terminalScreen.serialize();
  assert.equal(terminalScreen.getVisibleText().trimEnd(), `❭ SWE-2 High\n${footer}`);
  terminalScreen.dispose();
});
