import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  addBookmarkDialog,
  addBookmarkFromModal,
  bookmarksPane,
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  expectPreviewPath,
  launchWindow,
  registerRepo,
  seedTopics,
  topicCard,
  visibleWorktreeView,
  worktreeRow,
  type E2eContext,
} from "./helpers";

// 1x1 の PNG。中身は問わないので最小のものを使う。
const PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const PLACEHOLDER = "Add URL or /tmp/file.md";

async function openAddBookmarkDialog(window: Page): Promise<Locator> {
  await bookmarksPane(window).getByRole("button", { name: "Add bookmark" }).click();
  const dialog = addBookmarkDialog(window);
  await expect(dialog).toBeVisible();
  return dialog;
}

// ブックマークは topic ごとに持つ。空の topic を 1 つ選んだ状態で起動する。
async function launchWithTopic(
  context: E2eContext,
  topicNames: string[] = ["Bookmarking"],
): Promise<{ app: ElectronApplication; window: Page; repoDir: string }> {
  const repoDir = await createCommittedRepo(context);
  const repoId = await registerRepo(context, repoDir);
  await seedTopics(
    context,
    topicNames.map((name) => ({ repoId, name })),
  );
  const { app, window } = await launchWindow(context);
  await topicCard(window, topicNames[0]).click();
  return { app, window, repoDir };
}

// 実際のクリップボードは使えないので、画像 1 件を持つ paste イベントを入力欄へ送る。
// 実際の貼り付けと同じく、フォーカスされた入力欄が起点になる。
async function pasteImage(dialog: Locator): Promise<void> {
  const input = dialog.getByPlaceholder(PLACEHOLDER);
  await input.focus();
  await input.evaluate(async (element, dataUrl) => {
    const blob = await (await fetch(dataUrl)).blob();
    const transfer = new DataTransfer();
    transfer.items.add(new File([blob], "clipboard.png", { type: "image/png" }));
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true }));
  }, PNG_DATA_URL);
}

test("入力欄に URL を入れて Enter でブックマークが増える", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const launched = await launchWithTopic(context);
    app = launched.app;
    const window = launched.window;

    const pane = bookmarksPane(window);
    await expect(pane).toBeVisible();
    await expect(pane.getByRole("listitem")).toHaveCount(0);

    await addBookmarkFromModal(window, "http://example.com/typed");
    await expect(pane.getByRole("listitem")).toHaveCount(1);
    await expect(pane).toContainText("http://example.com/typed");

    // http/https でないものは登録されず、ダイアログが開いたままエラーが出て入力も残る
    const dialog = await openAddBookmarkDialog(window);
    const input = dialog.getByPlaceholder(PLACEHOLDER);
    await input.fill("ftp://example.com/file");
    await input.press("Enter");
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(input).toHaveValue("ftp://example.com/file");
    await expect(pane.getByRole("listitem")).toHaveCount(1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    await closeYuru(app);
  }
});

test("Bookmarks は件数を出し、見出しクリックでたためる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const launched = await launchWithTopic(context);
    app = launched.app;
    const window = launched.window;

    const pane = bookmarksPane(window);
    await expect(pane.getByLabel("0 bookmarks")).toHaveText("0");

    await addBookmarkFromModal(window, "http://example.com/one");
    await expect(pane.getByLabel("1 bookmarks")).toHaveText("1");

    await addBookmarkFromModal(window, "http://example.com/two");
    await expect(pane.getByLabel("2 bookmarks")).toHaveText("2");

    await pane
      .getByRole("listitem")
      .filter({ hasText: "http://example.com/one" })
      .getByLabel("Remove bookmark")
      .click();
    await expect(pane.getByLabel("1 bookmarks")).toHaveText("1");

    // たたむと一覧は隠れ、件数は見出しに残る
    const toggle = pane.getByRole("button", { name: /^Bookmarks/ });
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(pane.getByRole("listitem")).toHaveCount(0);
    await expect(pane.getByLabel("1 bookmarks")).toHaveText("1");

    // たたんだ状態から追加すると自動で展開する
    await addBookmarkFromModal(window, "http://example.com/three");
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(pane.getByRole("listitem")).toHaveCount(2);
  } finally {
    await closeYuru(app);
  }
});

test("貼り付けた画像は × で破棄でき、打ちかけの URL は消えない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const launched = await launchWithTopic(context);
    app = launched.app;
    const window = launched.window;

    const dialog = await openAddBookmarkDialog(window);
    const input = dialog.getByPlaceholder(PLACEHOLDER);
    await input.fill("http://example.com/typing");
    await pasteImage(dialog);
    await expect(dialog.getByRole("button", { name: "Discard image" })).toBeVisible();

    // チップは透明な入力欄の下にあるが、× は押せる
    await dialog.getByRole("button", { name: "Discard image" }).click();
    await expect(dialog.getByRole("button", { name: "Discard image" })).toHaveCount(0);
    await expect(input).toHaveValue("http://example.com/typing");
    await expect(bookmarksPane(window).getByRole("listitem")).toHaveCount(0);
  } finally {
    await closeYuru(app);
  }
});

test("入力欄に画像を貼り付けて Enter で画像のブックマークが増える", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const launched = await launchWithTopic(context);
    app = launched.app;
    const window = launched.window;

    const pane = bookmarksPane(window);
    const dialog = await openAddBookmarkDialog(window);
    await pasteImage(dialog);

    // 貼り付けただけでは登録されず、添付として入力欄に留まる
    // 添付は、入力欄の中に × で破棄できるチップとして出る。
    const attachment = dialog.getByRole("button", { name: "Discard image" });
    const input = dialog.getByPlaceholder(PLACEHOLDER);
    await expect(attachment).toBeVisible();
    await expect(pane.getByRole("listitem")).toHaveCount(0);
    // 入力欄は外れずに残るので、貼り付けた直後もそのまま Enter を受けられる
    await expect(input).toBeFocused();

    await input.press("Enter");
    await expect(dialog).toHaveCount(0);

    await expect(pane.getByRole("listitem")).toHaveText([/Pasted image/]);
    const row = pane.getByRole("listitem").filter({ hasText: "Pasted image" });
    // 実体は ~/.yuru/bookmark-images に保存され、行のサムネイルはそれを直接指す
    const images = await readdir(path.join(context.yuruHome, "bookmark-images"));
    expect(images).toHaveLength(1);
    await expect(row.locator("img")).toHaveAttribute("src", new RegExp(`^file://.*${images[0]}$`));

    // 行のクリックは、外部ブラウザではなくプレビューで開く
    await row.getByRole("button", { name: "Pasted image" }).click();
    await expect(
      codePanel(window).getByRole("heading", { name: images[0], exact: true }),
    ).toBeVisible();
    // git を通さない 1 枚絵として出る (Before / After には割れない)
    await expect(codePanel(window).getByRole("figure")).toHaveText([/^1 × 1 · /]);

    // 削除するとブックマークも実体も残らない
    await row.getByRole("button", { name: "Remove bookmark" }).click();
    await expect(pane.getByRole("listitem")).toHaveCount(0);
    expect(await readdir(path.join(context.yuruHome, "bookmark-images"))).toHaveLength(0);
  } finally {
    await closeYuru(app);
  }
});

test("worktree の外のファイルを絶対パスでブックマークでき、開くと External としてコードパネルに出る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  const outsideDir = await mkdtemp(path.join(tmpdir(), "yuru-e2e-bookmark-"));
  try {
    const notePath = path.join(outsideDir, "notes.md");
    await writeFile(notePath, "# Notes\n");
    const launched = await launchWithTopic(context);
    app = launched.app;
    const window = launched.window;

    const pane = bookmarksPane(window);
    await addBookmarkFromModal(window, notePath);
    const row = pane.getByRole("listitem").filter({ hasText: "notes.md" });
    await expect(row).toHaveCount(1);

    // 存在しない相対パスは登録しない。
    const dialog = await openAddBookmarkDialog(window);
    const input = dialog.getByPlaceholder(PLACEHOLDER);
    await input.fill("relative/notes.md");
    await input.press("Enter");
    await expect(dialog.getByRole("alert")).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(pane.getByRole("listitem")).toHaveCount(1);

    await row.getByRole("button", { name: /notes\.md/ }).click();
    await expect(codePanel(window).getByLabel("Worktree: External")).toBeVisible();
    await expect(codePanel(window)).toContainText("Notes");
  } finally {
    await closeYuru(app);
    await rm(outsideDir, { recursive: true, force: true });
    await context.cleanup();
  }
});

test("パスのブックマークは、開いた時点でその場所にあるものに合わせて開き、無ければエラーだけを出す", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "main readme\n",
      "docs/guide.md": "guide\n",
    });
    const feature = await createGitWorktree(context, repoDir, "feature");
    await writeFile(path.join(feature, "README.md"), "feature readme\n");
    const outsideBase = await mkdtemp(path.join(tmpdir(), "yuru-e2e-bookmark-"));
    context.addCleanupDir(outsideBase);
    const outsideDir = path.join(outsideBase, "outside");
    await mkdir(outsideDir);
    await writeFile(path.join(outsideDir, "inside-outside.md"), "x\n");
    const changing = path.join(outsideBase, "changing");

    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      {
        repoId,
        name: "Bookmarking",
        worktrees: [{ worktreePath: feature, createdByTopic: true }],
      },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Bookmarking").click();

    const pane = bookmarksPane(window);
    const view = visibleWorktreeView(window);
    const open = async (target: string): Promise<void> => {
      await pane.getByTitle(target, { exact: true }).click();
    };
    for (const target of [
      path.join(feature, "README.md"),
      path.join(repoDir, "docs"),
      outsideDir,
      changing,
    ]) {
      await addBookmarkFromModal(window, target);
    }
    await expect(pane.getByRole("listitem")).toHaveCount(4);

    // worktree の中のファイルは External でなく、その worktree のファイルとして開く。
    await worktreeRow(window, "main").click();
    await open(path.join(feature, "README.md"));
    await expectPreviewPath(window, "README.md");
    await expect(codePanel(window).getByLabel(/^Worktree: /)).toHaveText("feature");
    await expect(codePanel(window)).toContainText("feature readme");

    // 存在しなければ、表示中のファイルもブックマークも変えない。
    await open(changing);
    await expect(window.getByRole("alert")).toContainText("Failed to open bookmark.");
    await expect(window.getByRole("alert")).toContainText(changing);
    await expectPreviewPath(window, "README.md");
    await expect(pane.getByRole("listitem")).toHaveCount(4);

    // worktree の外のディレクトリ。
    await open(outsideDir);
    await expect(view.getByRole("tree", { name: outsideDir, exact: true })).toBeVisible();
    await expect(
      view.getByRole("treeitem", { name: "inside-outside.md", exact: true }),
    ).toBeVisible();

    // worktree の中のディレクトリは、その worktree の Files で開く。
    await open(path.join(repoDir, "docs"));
    await expect(view.getByRole("tree", { name: outsideDir, exact: true })).toHaveCount(0);
    await expect(view.getByRole("treeitem", { name: "guide.md", exact: true })).toBeVisible();

    // 登録した後にできたファイル。
    await writeFile(changing, "created later\n");
    await open(changing);
    await expect(codePanel(window).getByLabel("Worktree: External")).toBeVisible();
    await expect(codePanel(window)).toContainText("created later");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ブックマークは topic ごとに分かれ、同じ topic の worktree を切り替えても変わらない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "shared-bookmarks");
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "First", worktrees: [{ worktreePath, createdByTopic: true }] },
      { repoId, name: "Second" },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "First").click();

    const pane = bookmarksPane(window);
    await addBookmarkFromModal(window, "http://example.com/first");
    await expect(pane.getByRole("listitem")).toHaveCount(1);

    await worktreeRow(window, "shared-bookmarks").click();
    await expect(pane.getByLabel("1 bookmarks")).toHaveText("1");
    await expect(pane.getByRole("listitem")).toHaveCount(1);

    await topicCard(window, "Second").click();
    await expect(pane.getByLabel("0 bookmarks")).toHaveText("0");
    await expect(pane.getByRole("listitem")).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
