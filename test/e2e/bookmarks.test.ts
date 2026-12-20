import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  bookmarksButton,
  bookmarksPopover,
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  launchWindow,
  registerRepo,
  seedTopics,
  topicCard,
  worktreeRow,
  type E2eContext,
} from "./helpers";

// 1x1 の PNG。中身は問わないので最小のものを使う。
const PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const PLACEHOLDER = "URL または /tmp/file.md を追加...";

async function openBookmarks(window: Page): Promise<Locator> {
  await bookmarksButton(window).click();
  await expect(bookmarksPopover(window)).toBeVisible();
  return bookmarksPopover(window);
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
async function pasteImage(pane: Locator): Promise<void> {
  const input = pane.getByPlaceholder(PLACEHOLDER);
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

    const pane = await openBookmarks(window);
    await expect(pane.getByText("No bookmarks", { exact: true })).toBeVisible();

    const input = pane.getByPlaceholder(PLACEHOLDER);
    await input.fill("http://example.com/typed");
    await input.press("Enter");

    await expect(pane.getByRole("listitem")).toHaveCount(1);
    await expect(pane).toContainText("http://example.com/typed");
    // 成功したら入力は空に戻る
    await expect(input).toHaveValue("");

    // http/https でないものは登録されず、入力は直せるように残る
    await input.fill("ftp://example.com/file");
    await input.press("Enter");
    await expect(pane.getByRole("listitem")).toHaveCount(1);
    await expect(input).toHaveValue("ftp://example.com/file");
  } finally {
    await closeYuru(app);
  }
});

test("Bookmarks ボタンは件数を出し、0 件では出さない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const launched = await launchWithTopic(context);
    app = launched.app;
    const window = launched.window;

    const tab = bookmarksButton(window);
    await expect(tab.getByLabel(/ bookmarks$/)).toHaveCount(0);

    const pane = await openBookmarks(window);
    const input = pane.getByPlaceholder(PLACEHOLDER);
    await input.fill("http://example.com/one");
    await input.press("Enter");
    await expect(tab.getByLabel(/ bookmarks$/)).toHaveText("1");

    await input.fill("http://example.com/two");
    await input.press("Enter");
    await expect(tab.getByLabel(/ bookmarks$/)).toHaveText("2");

    await pane
      .getByRole("listitem")
      .filter({ hasText: "http://example.com/one" })
      .getByLabel("Remove bookmark")
      .click();
    await expect(tab.getByLabel(/ bookmarks$/)).toHaveText("1");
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

    const pane = await openBookmarks(window);
    const input = pane.getByPlaceholder(PLACEHOLDER);
    await input.fill("http://example.com/typing");
    await pasteImage(pane);
    await expect(pane.getByRole("button", { name: "Discard image" })).toBeVisible();

    // チップは透明な入力欄の下にあるが、× は押せる
    await pane.getByRole("button", { name: "Discard image" }).click();
    await expect(pane.getByRole("button", { name: "Discard image" })).toHaveCount(0);
    await expect(input).toHaveValue("http://example.com/typing");
    await expect(pane.getByRole("listitem")).toHaveCount(0);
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

    const pane = await openBookmarks(window);
    await pasteImage(pane);

    // 貼り付けただけでは登録されず、添付として入力欄に留まる
    // 添付は、入力欄の中に × で破棄できるチップとして出る。
    const attachment = pane.getByRole("button", { name: "Discard image" });
    const input = pane.getByPlaceholder(PLACEHOLDER);
    await expect(attachment).toBeVisible();
    await expect(pane.getByRole("listitem")).toHaveCount(0);
    // 入力欄は外れずに残るので、貼り付けた直後もそのまま Enter を受けられる
    await expect(input).toBeFocused();

    await input.press("Enter");

    await expect(pane.getByRole("listitem")).toHaveText([/Pasted image/]);
    const row = pane.getByRole("listitem").filter({ hasText: "Pasted image" });
    // 実体は ~/.yuru/bookmark-images に保存され、行のサムネイルはそれを直接指す
    const images = await readdir(path.join(context.yuruHome, "bookmark-images"));
    expect(images).toHaveLength(1);
    await expect(row.locator("img")).toHaveAttribute("src", new RegExp(`^file://.*${images[0]}$`));
    // 添付は登録後に消える
    await expect(attachment).toHaveCount(0);

    // 行のクリックは、外部ブラウザではなくプレビューで開く
    await row.getByRole("button", { name: "Pasted image" }).click();
    await expect(
      codePanel(window).getByRole("heading", { name: images[0], exact: true }),
    ).toBeVisible();
    // git を通さない 1 枚絵として出る (Before / After には割れない)
    await expect(codePanel(window).getByRole("figure")).toHaveText([/^1 × 1 · /]);

    // 開くと浮き窓は閉じる。削除するとブックマークも実体も残らない
    await expect(bookmarksPopover(window)).toHaveCount(0);
    await openBookmarks(window);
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

    const pane = await openBookmarks(window);
    const input = pane.getByPlaceholder(PLACEHOLDER);
    await input.fill(notePath);
    await input.press("Enter");
    const row = pane.getByRole("listitem").filter({ hasText: "notes.md" });
    await expect(row).toHaveCount(1);

    // 存在しない相対パスは登録しない。
    await input.fill("relative/notes.md");
    await input.press("Enter");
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

    const pane = await openBookmarks(window);
    await expect(window.getByRole("dialog", { name: "Bookmarks · First" })).toBeVisible();
    const input = pane.getByPlaceholder(PLACEHOLDER);
    await input.fill("http://example.com/first");
    await input.press("Enter");
    await expect(pane.getByRole("listitem")).toHaveCount(1);
    await window.keyboard.press("Escape");

    await worktreeRow(window, "shared-bookmarks").click();
    await expect(bookmarksButton(window).getByLabel(/ bookmarks$/)).toHaveText("1");

    await topicCard(window, "Second").click();
    await expect(bookmarksButton(window).getByLabel(/ bookmarks$/)).toHaveCount(0);
    const secondPane = await openBookmarks(window);
    await expect(window.getByRole("dialog", { name: "Bookmarks · Second" })).toBeVisible();
    await expect(secondPane.getByText("No bookmarks", { exact: true })).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
