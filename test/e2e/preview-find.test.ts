import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import {
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  expectPreviewPath,
  launchWindow,
  openTopicTerminal,
  registerRepo,
  visibleWorktreeView,
} from "./helpers";

// 検索は Markdown の記法ではなく描画されたテキストに対して行う。強調をまたぐ needle と大文字の
// NEEDLE も同じ 1 語として数え、段落をまたぐ endof + block は繋げない。最後の 1 件はスクロール
// しないと見えない位置に置く。
const findMarkdown = [
  "# find e2e",
  "",
  "alpha needle one.",
  "",
  "- list item with nee**dle** inside",
  "",
  "paragraph ending with endof",
  "",
  "block starts this paragraph.",
  "",
  ...Array.from({ length: 80 }, (_, index) => `filler line ${index}\n`),
  "last **NEEDLE** here.",
  "",
].join("\n");

test("Markdown プレビューを Cmd+F で検索できる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "find.md": findMarkdown });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);
    const sessionView = visibleWorktreeView(window);

    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("treeitem", { name: "find.md", exact: true }).click();
    await expectPreviewPath(window, "find.md");
    await expect(
      codePanel(window).getByRole("document", { name: "Markdown preview" }),
    ).toContainText("alpha needle one.");

    await window.keyboard.press("Meta+F");
    await expect(sessionView.getByPlaceholder("Find", { exact: true })).toBeFocused();
    await sessionView.getByPlaceholder("Find", { exact: true }).fill("needle");

    // 強調をまたぐ nee**dle** と大文字の NEEDLE も 1 件ずつ数える
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/3");
    expect(await highlightSize(window, "markdown-find")).toBe(3);
    expect(await highlightSize(window, "markdown-find-active")).toBe(1);

    // 3 件目は下の方にあるので、選ぶとそこまでスクロールする
    const preview = codePanel(window).getByRole("document", { name: "Markdown preview" });
    expect(await preview.evaluate((element) => element.scrollTop)).toBe(0);
    await window.keyboard.press("Enter");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("2/3");
    await window.keyboard.press("Enter");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("3/3");
    await expect.poll(() => preview.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);

    // 段落をまたいだ文字列は繋げない
    await sessionView.getByPlaceholder("Find", { exact: true }).fill("endofblock");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("0/0");
    expect(await highlightSize(window, "markdown-find")).toBeNull();

    // 閉じたら塗りも消える
    await window.keyboard.press("Escape");
    await expect(sessionView.getByPlaceholder("Find", { exact: true })).toBeHidden();
    expect(await highlightSize(window, "markdown-find")).toBeNull();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("一致が数万件ある Markdown でも検索できる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    // 1 文字で探すと一致が数万件になる。まとめて Highlight に渡す作りだと、この数で落ちる。
    const repoDir = await createCommittedRepo(context, { "huge.md": `${"a".repeat(100_000)}\n` });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);
    const sessionView = visibleWorktreeView(window);

    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("treeitem", { name: "huge.md", exact: true }).click();
    await expectPreviewPath(window, "huge.md");
    await expect(
      codePanel(window).getByRole("document", { name: "Markdown preview" }),
    ).toContainText("aaa");

    await window.keyboard.press("Meta+F");
    await sessionView.getByPlaceholder("Find", { exact: true }).fill("a");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/100000", {
      timeout: 30_000,
    });
    expect(await highlightSize(window, "markdown-find")).toBe(100_000);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("閲覧モードのファイル内検索も Cmd+F で使える", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "app.ts": "export const needle = 1;\nexport const other = needle + 1;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);
    const sessionView = visibleWorktreeView(window);

    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("treeitem", { name: "app.ts", exact: true }).click();
    await expectPreviewPath(window, "app.ts");
    await expect(codePanel(window).getByRole("group", { name: /^Line \d+$/ })).toHaveCount(3);

    await window.keyboard.press("Meta+F");
    await sessionView.getByPlaceholder("Find", { exact: true }).fill("needle");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/2");
    await expect(sessionView.locator("mark")).toHaveCount(2);
    await expect(sessionView.locator('mark[aria-current="true"]')).toHaveCount(1);

    await window.keyboard.press("Enter");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("2/2");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ファイル内検索は Preview・View・Edit のすべてで大文字と小文字の区別を切り替えられる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "find.md": "alpha needle and NEEDLE and nee**dle**.\n",
      "app.ts": "export const a = 'needle';\nexport const b = 'NEEDLE';\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);
    const sessionView = visibleWorktreeView(window);

    // Markdown Preview
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("treeitem", { name: "find.md", exact: true }).click();
    await expectPreviewPath(window, "find.md");
    await expect(
      codePanel(window).getByRole("document", { name: "Markdown preview" }),
    ).toContainText("alpha needle");

    await window.keyboard.press("Meta+F");
    const findInput = sessionView.getByPlaceholder("Find", { exact: true });
    const matchCaseButton = codePanel(window).getByRole("button", { name: "Match case" });
    await expect(matchCaseButton).toHaveAttribute("aria-pressed", "false");
    await findInput.fill("needle");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/3");

    await matchCaseButton.click();
    await expect(matchCaseButton).toHaveAttribute("aria-pressed", "true");
    await expect(findInput).toBeFocused();
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/2");
    expect(await highlightSize(window, "markdown-find")).toBe(2);

    // 閉じて開き直しても設定を維持し、再度クリックで戻せる
    await window.keyboard.press("Escape");
    await window.keyboard.press("Meta+F");
    await expect(matchCaseButton).toHaveAttribute("aria-pressed", "true");
    await matchCaseButton.click();
    await expect(matchCaseButton).toHaveAttribute("aria-pressed", "false");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/3");

    // View モード (SourceViewer)
    await sessionView.getByRole("treeitem", { name: "app.ts", exact: true }).click();
    await expectPreviewPath(window, "app.ts");
    await expect(codePanel(window).getByRole("group", { name: /^Line \d+$/ })).toHaveCount(3);

    await window.keyboard.press("Meta+F");
    await sessionView.getByPlaceholder("Find", { exact: true }).fill("needle");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/2");
    await codePanel(window).getByRole("button", { name: "Match case" }).click();
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/1");
    await expect(sessionView.locator("mark")).toHaveCount(1);

    // Edit モード (CodeEditor)
    await codePanel(window)
      .getByRole("group", { name: "View mode" })
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await expect(window.locator(".cm-editor")).toBeVisible();

    await window.keyboard.press("Meta+F");
    await sessionView.getByPlaceholder("Find", { exact: true }).fill("needle");
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/2");
    await codePanel(window).getByRole("button", { name: "Match case" }).click();
    await expect(sessionView.getByRole("status", { name: "Find status" })).toHaveText("1/1");
    await expect(codePanel(window).locator("mark")).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

// CSS Custom Highlight API で塗ったマッチは DOM に出ないので、登録内容を直接数える。
// 未登録 (検索していない) なら null。
function highlightSize(window: Page, name: string): Promise<number | null> {
  return window.evaluate((highlightName) => {
    const highlight = CSS.highlights.get(highlightName);
    return highlight ? highlight.size : null;
  }, name);
}
