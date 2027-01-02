import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import {
  closeYuru,
  codePanel,
  codeSearch,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  expectPreviewPath,
  fileSearch,
  launchWindow,
  openTopicTerminal,
  registerRepo,
  seedTopics,
  selectTopicWorktree,
  writeFiles,
} from "./helpers";

test("Cmd+P でファイル検索パレットを開き選択したファイルをプレビューする", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "src/app.ts": "export const paletteTarget = true;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+P");
    await expect(window.getByPlaceholder("Search files by name")).toBeVisible();
    await window.getByPlaceholder("Search files by name").fill("app");
    await expect(fileSearch(window).getByRole("option", { name: "app.ts" })).toBeVisible();

    await fileSearch(window).getByRole("option", { name: "app.ts" }).click();
    await expect(fileSearch(window)).toBeHidden();
    await expectPreviewPath(window, "src/app.ts");

    await window.keyboard.press("Meta+P");
    await expect(fileSearch(window)).toBeVisible();
    await window.keyboard.press("Escape");
    await expect(fileSearch(window)).toBeHidden();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Cmd+Shift+F で code search を開き結果をプレビューする", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "src/app.ts": "export const searchNeedle = 'YURU_NEEDLE';\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+Shift+F");
    await expect(
      window.getByRole("tab", { name: "Search", exact: true, selected: true }),
    ).toBeVisible();
    await expect(window.getByPlaceholder("Search code")).toBeFocused();
    await window.getByPlaceholder("Search code").fill("YURU_NEEDLE");

    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toContainText(
      "1 matches",
      {
        timeout: 10_000,
      },
    );
    await expect(codeSearch(window).getByRole("group", { name: "app.ts" })).toBeVisible();
    await codeSearch(window).getByRole("option", { name: "YURU_NEEDLE" }).click();
    await expectPreviewPath(window, "src/app.ts");
    const matchedLine = codePanel(window).getByRole("group", { name: "Line 1", exact: true });
    await expect(matchedLine).toHaveAttribute("aria-current", "true");
    await expect(matchedLine).toContainText("YURU_NEEDLE");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ファイル検索パレットは空入力のとき最近開いたファイルを repo 共通で出し、再起動後も残す", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "src/recent-one.ts": "export const label = 'from main worktree';\n",
      "src/recent-two.ts": "export const two = 2;\n",
    });
    const otherWorktree = await createGitWorktree(context, repoDir, "recent-other");
    await writeFiles(otherWorktree, {
      "src/recent-one.ts": "export const label = 'from other worktree';\n",
    });
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "recent-other", worktrees: [{ worktreePath: otherWorktree }] }]);

    let launched = await launchWindow(context);
    app = launched.app;
    await openTopicTerminal(launched.window);

    await openFromPalette(launched.window, "recent-one", "src/recent-one.ts");
    await openFromPalette(launched.window, "recent-two", "src/recent-two.ts");

    await closeYuru(app);
    app = null;

    launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    // 別の worktree でも、同じ repo で開いたファイルがそのまま候補になる。
    await selectTopicWorktree(window, "recent-other", "recent-other");

    await window.keyboard.press("Meta+P");
    await expect(window.getByPlaceholder("Search files by name")).toHaveValue("");
    await expect(fileSearch(window).getByRole("option")).toHaveText([
      /recent-two\.ts/,
      /recent-one\.ts/,
    ]);

    // 開くのは選択中 worktree のファイル。
    await fileSearch(window).getByRole("option", { name: "recent-one.ts" }).click();
    await expectPreviewPath(window, "src/recent-one.ts");
    await expect(codePanel(window).getByText("from other worktree")).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

async function openFromPalette(window: Page, query: string, fullPath: string): Promise<void> {
  await window.keyboard.press("Meta+P");
  await window.getByPlaceholder("Search files by name").fill(query);
  await expect(
    fileSearch(window).getByRole("option", { name: query, selected: true }),
  ).toBeVisible();
  await window.keyboard.press("Enter");
  await expect(fileSearch(window)).toBeHidden();
  await expectPreviewPath(window, fullPath);
}

test("ファイル検索パレットは Enter で先頭候補を開ける", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "docs/target-note.md": "target\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+P");
    await window.getByPlaceholder("Search files by name").fill("target");
    await expect(
      fileSearch(window).getByRole("option", { name: "target-note.md", selected: true }),
    ).toBeVisible();
    await window.keyboard.press("Enter");

    await expect(fileSearch(window)).toBeHidden();
    await expectPreviewPath(window, "docs/target-note.md");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("code search は複数結果から別の一致行を開ける", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/first.ts": "export const token = 'YURU_MULTI_MATCH';\n",
      "src/second.ts": "export const token = 'YURU_MULTI_MATCH';\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+Shift+F");
    await window.getByPlaceholder("Search code").fill("YURU_MULTI_MATCH");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toContainText(
      "2 matches",
      {
        timeout: 10_000,
      },
    );
    await expect(codeSearch(window).getByRole("option")).toHaveCount(2);
    const secondGroup = codeSearch(window).getByRole("group", { name: "second.ts" });
    await expect(secondGroup).toBeVisible();
    await secondGroup.getByRole("option", { name: "YURU_MULTI_MATCH" }).click();

    await expectPreviewPath(window, "src/second.ts");
    const matchedLine = codePanel(window).getByRole("group", { name: "Line 1", exact: true });
    await expect(matchedLine).toHaveAttribute("aria-current", "true");
    await expect(matchedLine).toContainText("YURU_MULTI_MATCH");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("code search は空クエリと no results を表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/app.ts": "export const value = 'present';\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+Shift+F");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "No query",
    );
    await window.getByPlaceholder("Search code").fill("YURU_NO_SUCH_MATCH");

    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "No results",
      {
        timeout: 10_000,
      },
    );
    await expect(codeSearch(window).getByRole("option")).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("code search は入力を続けた時に直前の大量の結果を残さない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const files = Object.fromEntries(
      Array.from({ length: 500 }, (_, index) => [
        `src/broad-${String(index).padStart(3, "0")}.ts`,
        `${"a ".repeat(80)}\n`,
      ]),
    );
    files["src/narrow.ts"] = "ab\n";
    const repoDir = await createCommittedRepo(context, files);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+Shift+F");
    const input = window.getByPlaceholder("Search code");
    await input.fill("a");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "Showing first 500 matches",
      {
        timeout: 10_000,
      },
    );
    await expect(codeSearch(window).getByRole("option")).toHaveCount(500);

    await input.fill("ab");
    await expect(codeSearch(window).getByRole("option")).toHaveCount(0);
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "Searching...",
    );
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "1 matches",
      {
        timeout: 10_000,
      },
    );
    await expect(codeSearch(window).getByRole("group", { name: "narrow.ts" })).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("code search は大文字と小文字の区別を切り替えられる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/cases.ts": [
        "export const lower = 'caseNeedle';",
        "export const upper = 'CASENEEDLE';",
        "export const mixed = 'CaseNeedle';",
        "",
      ].join("\n"),
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+Shift+F");
    const input = window.getByPlaceholder("Search code");
    const matchCaseButton = codeSearch(window).getByRole("button", { name: "Match case" });
    await expect(matchCaseButton).toHaveAttribute("aria-pressed", "false");

    await input.fill("caseNeedle");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "3 matches",
      { timeout: 10_000 },
    );

    await matchCaseButton.click();
    await expect(matchCaseButton).toHaveAttribute("aria-pressed", "true");
    await expect(input).toBeFocused();
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "1 matches",
      { timeout: 10_000 },
    );
    await expect(codeSearch(window).getByRole("option")).toHaveCount(1);

    await matchCaseButton.click();
    await expect(matchCaseButton).toHaveAttribute("aria-pressed", "false");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toHaveText(
      "3 matches",
      { timeout: 10_000 },
    );
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
