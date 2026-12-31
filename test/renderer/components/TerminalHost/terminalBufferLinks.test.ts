import assert from "node:assert/strict";
import { test } from "vitest";

const { Terminal } = (await import("@xterm/headless")).default;
const { findTerminalLinksInBufferLine } =
  await import("../../../../src/renderer/components/TerminalHost/terminalBufferLinks.ts");

type HeadlessTerminal = InstanceType<typeof Terminal>;
type BufferLink = ReturnType<typeof findTerminalLinksInBufferLine>[number];

// パスのリンクならそのパス。
function linkPath(link: BufferLink | undefined): string | undefined {
  return link?.kind === "path" ? link.path : undefined;
}

function writeAll(terminal: HeadlessTerminal, data: string): Promise<void> {
  return new Promise((resolve) => {
    terminal.write(data, resolve);
  });
}

test("findTerminalLinksInBufferLine は自動折り返しを跨ぐパスのリンクを検出する", async () => {
  const terminal = new Terminal({ cols: 12, rows: 6 });
  await writeAll(terminal, "open src/very/long/file.ts:12");

  const expected = [
    {
      kind: "path",
      text: "src/very/long/file.ts:12",
      startIndex: 5,
      path: "src/very/long/file.ts",
      line: 12,
      range: {
        start: { x: 6, y: 1 },
        end: { x: 5, y: 3 },
      },
    },
  ];
  for (const bufferLineNumber of [1, 2, 3]) {
    assert.deepEqual(
      findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, bufferLineNumber),
      expected,
    );
  }
  assert.deepEqual(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 4), []);

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は自動折り返しを跨ぐ追加リンクを検出する", async () => {
  const terminal = new Terminal({ cols: 12, rows: 4 });
  await writeAll(terminal, "See owner/repo#123");

  const findExtraLinks = (lineText: string) => {
    const startIndex = lineText.indexOf("owner/repo#123");
    return startIndex === -1
      ? []
      : [
          {
            text: "owner/repo#123",
            startIndex,
            url: "https://github.com/owner/repo/pull/123",
          },
        ];
  };
  const expected = [
    {
      kind: "url",
      text: "owner/repo#123",
      startIndex: 4,
      url: "https://github.com/owner/repo/pull/123",
      range: {
        start: { x: 5, y: 1 },
        end: { x: 6, y: 2 },
      },
    },
  ];
  for (const bufferLineNumber of [1, 2]) {
    assert.deepEqual(
      findTerminalLinksInBufferLine(
        terminal.buffer.active,
        terminal.cols,
        bufferLineNumber,
        findExtraLinks,
      ),
      expected,
    );
  }

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は全角文字のセル幅を考慮する", async () => {
  const terminal = new Terminal({ cols: 12, rows: 4 });
  await writeAll(terminal, "日本 src/file.ts");

  const expectedRange = {
    start: { x: 6, y: 1 },
    end: { x: 4, y: 2 },
  };
  for (const bufferLineNumber of [1, 2]) {
    assert.deepEqual(
      findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, bufferLineNumber)[0]
        ?.range,
      expectedRange,
    );
  }

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は TUI が複数行に描画したパスのリンクを各行で検出する", async () => {
  const terminal = new Terminal({ cols: 17, rows: 5 });
  await writeAll(terminal, "open src/rendere\r\n  r/components/Te\r\n  rminal.tsx:12");

  const expectedLink = {
    kind: "path",
    text: "src/renderer/components/Terminal.tsx:12",
    startIndex: 0,
    path: "src/renderer/components/Terminal.tsx",
    line: 12,
  };
  assert.deepEqual(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 1), [
    {
      ...expectedLink,
      range: {
        start: { x: 6, y: 1 },
        end: { x: 16, y: 1 },
      },
    },
  ]);
  assert.deepEqual(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 2), [
    {
      ...expectedLink,
      range: {
        start: { x: 3, y: 2 },
        end: { x: 17, y: 2 },
      },
    },
  ]);
  assert.deepEqual(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 3), [
    {
      ...expectedLink,
      range: {
        start: { x: 3, y: 3 },
        end: { x: 15, y: 3 },
      },
    },
  ]);

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は右端より前で改行された TUI のパスのリンクを検出する", async () => {
  const terminal = new Terminal({ cols: 40, rows: 4 });
  await writeAll(terminal, "open src/components/very-long-\r\n  terminal-link-target.ts");

  for (const bufferLineNumber of [1, 2]) {
    assert.equal(
      linkPath(
        findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, bufferLineNumber)[0],
      ),
      "src/components/very-long-terminal-link-target.ts",
    );
  }

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は ./ で始まるパスや / の直後で改行された TUI のパスのリンクを結合する", async () => {
  // `./src/rend` や `src/renderer/` はそれだけでもパスの形だが、次の行に続きがありうる。
  const cases: [number, string, string][] = [
    [16, "open ./src/rend\r\n  erer/app.ts", "./src/renderer/app.ts"],
    [24, "open src/renderer/\r\n  components/Term.tsx", "src/renderer/components/Term.tsx"],
  ];
  for (const [cols, data, expected] of cases) {
    const terminal = new Terminal({ cols, rows: 4 });
    await writeAll(terminal, data);

    for (const bufferLineNumber of [1, 2]) {
      assert.equal(
        linkPath(
          findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, bufferLineNumber)[0],
        ),
        expected,
      );
    }

    terminal.dispose();
  }
});

test("findTerminalLinksInBufferLine は拡張子の途中で改行されたパスのリンクを検出する", async () => {
  const terminal = new Terminal({ cols: 16, rows: 4 });
  await writeAll(terminal, "open src/foo.ts\r\n  x");

  for (const bufferLineNumber of [1, 2]) {
    assert.equal(
      linkPath(
        findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, bufferLineNumber)[0],
      ),
      "src/foo.tsx",
    );
  }

  terminal.dispose();
});

test("findTerminalLinksInBufferLine はディレクトリを持たない長いパスのリンクを検出する", async () => {
  const terminal = new Terminal({ cols: 17, rows: 4 });
  await writeAll(terminal, "open aaaaaaaaaaa\r\n  aaaaa.ts");

  for (const bufferLineNumber of [1, 2]) {
    assert.equal(
      linkPath(
        findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, bufferLineNumber)[0],
      ),
      "aaaaaaaaaaaaaaaa.ts",
    );
  }

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は短い隣接行をパスのリンクに結合しない", async () => {
  const terminal = new Terminal({ cols: 20, rows: 4 });
  await writeAll(terminal, "docs/\r\npackage.json");

  // docs/ 自体はパスのリンクになるが、次行と結合しない。
  assert.deepEqual(
    findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 1).map((link) => [
      link.kind,
      link.text,
    ]),
    [["path", "docs/"]],
  );
  assert.equal(
    linkPath(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 2)[0]),
    "package.json",
  );

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は右端で終わる行をインデントのない次行に結合しない", async () => {
  const terminal = new Terminal({ cols: 16, rows: 4 });
  await writeAll(terminal, "prefixxxx docs/\r\npackage.json");

  // docs/ 自体はパスのリンクになるが、次行と結合しない。
  assert.deepEqual(
    findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 1).map((link) => [
      link.kind,
      link.text,
    ]),
    [["path", "docs/"]],
  );
  assert.equal(
    linkPath(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 2)[0]),
    "package.json",
  );

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は別々のパスのリンクが続く行を結合しない", async () => {
  const terminal = new Terminal({ cols: 20, rows: 4 });
  await writeAll(terminal, "prefixxxx src/one.ts\r\n  src/two.ts");

  assert.equal(
    linkPath(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 1)[0]),
    "src/one.ts",
  );
  assert.equal(
    linkPath(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 2)[0]),
    "src/two.ts",
  );

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は直前の単語をパスのリンクに結合しない", async () => {
  const terminal = new Terminal({ cols: 20, rows: 4 });
  await writeAll(terminal, "  explanation\r\n  src/file.ts");

  assert.deepEqual(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 1), []);
  assert.equal(
    linkPath(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 2)[0]),
    "src/file.ts",
  );

  terminal.dispose();
});

test("findTerminalLinksInBufferLine は TUI が複数行に描画した ~/ のパスを結合し、別々の ~/ パスは結合しない", async () => {
  const cases: [number, string, string][] = [
    [32, "open ~/.claude/plans/very-long\r\n  -name.md", "~/.claude/plans/very-long-name.md"],
    [26, "open ~/\r\n  .claude/settings.json", "~/.claude/settings.json"],
  ];
  for (const [cols, data, expected] of cases) {
    const terminal = new Terminal({ cols, rows: 4 });
    await writeAll(terminal, data);
    for (const bufferLineNumber of [1, 2]) {
      assert.equal(
        linkPath(
          findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, bufferLineNumber)[0],
        ),
        expected,
      );
    }
    terminal.dispose();
  }

  const separate = new Terminal({ cols: 30, rows: 4 });
  await writeAll(separate, "  ~/.claude/plans\r\n  ~/.claude/hooks");
  assert.equal(
    linkPath(findTerminalLinksInBufferLine(separate.buffer.active, separate.cols, 1)[0]),
    "~/.claude/plans",
  );
  assert.equal(
    linkPath(findTerminalLinksInBufferLine(separate.buffer.active, separate.cols, 2)[0]),
    "~/.claude/hooks",
  );
  separate.dispose();
});

test("findTerminalLinksInBufferLine は折り返した URL の範囲に全角括弧や後続文を含めない", async () => {
  const terminal = new Terminal({ cols: 16, rows: 4 });
  try {
    await writeAll(terminal, "（https://example.com）後続文");
    const expected = [
      {
        kind: "url",
        text: "https://example.com",
        url: "https://example.com",
        startIndex: 1,
        range: { start: { x: 3, y: 1 }, end: { x: 5, y: 2 } },
      },
    ];
    for (const line of [1, 2]) {
      assert.deepEqual(
        findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, line),
        expected,
      );
    }
    assert.deepEqual(findTerminalLinksInBufferLine(terminal.buffer.active, terminal.cols, 3), []);
  } finally {
    terminal.dispose();
  }
});
