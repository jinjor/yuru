import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { existsSync } from "node:fs";
import { createFakeAgentBin, fakeAgentEnv, fakePrintCommand } from "./fake-agents";
import {
  bookmarksPane,
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  expectPreviewPath,
  git,
  launchWindow,
  newSessionButton,
  openedExternalUrls,
  openMainTerminal,
  registerRepo,
  seedTopics,
  sidebar,
  stubOpenExternal,
  topicCard,
  visibleWorktreeView,
  worktreeRow,
  type E2eContext,
} from "./helpers";

// topic を選び、fake の agent の session を 1 つ動かした状態で起動する。agent の端末に
// print で文字列を出させ、topic の session のターミナルのリンクを確かめる。
async function launchTopicSession(
  context: E2eContext,
  repoDir: string,
  worktreePaths: string[] = [],
): Promise<{ app: ElectronApplication; window: Page }> {
  const repoId = await registerRepo(context, repoDir);
  await seedTopics(context, [
    {
      repoId,
      name: "Links",
      worktrees: worktreePaths.map((worktreePath) => ({ worktreePath, createdByTopic: true })),
    },
  ]);
  const binDir = await createFakeAgentBin(context.tmpHome);
  const { app, window } = await launchWindow(context, { env: fakeAgentEnv(binDir) });
  await stubOpenExternal(app);
  await topicCard(window, "Links").click();
  await newSessionButton(window, "Codex").click();
  await expect(window.locator(".xterm")).toContainText("FAKE_CODEX started", { timeout: 10_000 });
  return { app, window };
}

// agent に text を出力させ、その行を返す。
async function printInAgent(window: Page, text: string): Promise<Locator> {
  await window.locator(".xterm").click();
  await window.keyboard.type(fakePrintCommand(text));
  await window.keyboard.press("Enter");
  const row = window.locator(".xterm-rows > div", { hasText: text }).last();
  await expect(row).toBeVisible({ timeout: 10_000 });
  return row;
}

function bookmarkList(window: Page): Locator {
  return bookmarksPane(window).getByRole("list", { name: "Bookmarks" });
}

function collectDialogs(window: Page): string[] {
  const dialogs: string[] = [];
  window.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });
  return dialogs;
}

async function clickTerminalRowStart(row: Locator, window: Page): Promise<void> {
  const box = await row.boundingBox();
  if (!box) {
    throw new Error("Terminal row is not visible");
  }
  const x = box.x + 20;
  const y = box.y + box.height / 2;
  // xterm はターミナル外へ出ても最後のセルを覚えていて、同じセルへ一度に戻るとリンクを探し直さない。
  // 別のセルを経由してから目的のセルへ動かす。
  await window.mouse.move(box.x + 2, y);
  await window.mouse.move(x, y);
  await window.mouse.click(x, y);
}

test("OSC 8 ハイパーリンクのクリックは確認ダイアログなしで shell.openExternal に流れる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await stubOpenExternal(app);
    const dialogs = collectDialogs(window);

    await openMainTerminal(window);
    await window.locator(".xterm").click();
    // リンクテキストをシェル変数で組み立て、echo された入力行が出力行と
    // 同じテキストにならないようにする（クリック対象の行を一意にするため）。
    await window.keyboard.type(
      "T=TARGET; printf '\\e]8;;https://example.com/osc8\\aCLICK_OSC8_'\"$T\"'\\e]8;;\\a\\n'",
    );
    await window.keyboard.press("Enter");
    const linkRow = window.locator(".xterm-rows > div", { hasText: "CLICK_OSC8_TARGET" });
    await expect(linkRow).toBeVisible({ timeout: 10_000 });

    // 行の上には xterm のオーバーレイ要素が重なっていて locator.click() は
    // hit-target チェックで進まないため、座標を計算して mouse で直接クリックする。
    // リンクは行頭から始まるので、行の左端付近を狙う。
    const box = await linkRow.boundingBox();
    if (!box) {
      throw new Error("Link row is not visible");
    }
    const x = box.x + 20;
    const y = box.y + box.height / 2;
    await window.mouse.move(x, y);
    await window.mouse.click(x, y);

    await expect.poll(() => openedExternalUrls(app!)).toEqual(["https://example.com/osc8"]);
    expect(dialogs).toEqual([]);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("main の素のターミナルの URL は開くだけで、どこにもブックマークしない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await stubOpenExternal(app);

    await openMainTerminal(window);
    await window.locator(".xterm").click();
    await window.keyboard.type("H=http; printf '%s://127.0.0.1:1/from-terminal\\n' \"$H\"");
    await window.keyboard.press("Enter");
    const linkRow = window.locator(".xterm-rows > div", {
      hasText: "http://127.0.0.1:1/from-terminal",
    });
    await expect(linkRow).toBeVisible({ timeout: 10_000 });
    await clickTerminalRowStart(linkRow, window);

    await expect.poll(() => openedExternalUrls(app!)).toEqual(["http://127.0.0.1:1/from-terminal"]);
    await expect(bookmarksPane(window)).toHaveCount(0);
    expect(existsSync(path.join(context.yuruHome, "topic-bookmarks.json"))).toBe(false);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic の session のターミナルの全角括弧内の URL をクリックすると括弧や後続文を含めずに開いて topic のブックマークに登録する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const launched = await launchTopicSession(context, repoDir);
    app = launched.app;
    const window = launched.window;

    const linkRow = await printInAgent(window, "（http://example.com/clicked）。後続文");
    await clickTerminalRowStart(linkRow, window);

    await expect.poll(() => openedExternalUrls(app!)).toEqual(["http://example.com/clicked"]);
    const bookmarks = bookmarkList(window);
    await expect(bookmarks.getByRole("listitem")).toHaveCount(1);
    await expect(bookmarks).toContainText("http://example.com/clicked");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic の session のターミナルで #番号をクリックすると GitHub の Issue / PR を開いて topic のブックマークに登録する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    git(["remote", "add", "origin", "https://github.com/jinjor/yuru.git"], repoDir);
    const launched = await launchTopicSession(context, repoDir);
    app = launched.app;
    const window = launched.window;

    const referenceRow = await printInAgent(window, "#75");
    await clickTerminalRowStart(referenceRow, window);

    const expectedUrl = "https://github.com/jinjor/yuru/pull/75";
    await expect.poll(() => openedExternalUrls(app!)).toEqual([expectedUrl]);
    const bookmarks = bookmarkList(window);
    await expect(bookmarks.getByRole("listitem").filter({ hasText: expectedUrl })).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic のターミナルの相対パスは、1 つの worktree にしかなければそこで行番号付きで開き、複数にあれば選ばせる", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/shared.ts": "export const shared = 1;\nexport const second = 2;\nexport const third = 3;\n",
    });
    const feature = await createGitWorktree(context, repoDir, "feature");
    await writeFile(path.join(feature, "src", "feature-only.ts"), "line1\nline2\nfeature target\n");
    const launched = await launchTopicSession(context, repoDir, [feature]);
    app = launched.app;
    const window = launched.window;

    // feature にしかないファイルは、選んでいなくても feature で開く。
    const onlyRow = await printInAgent(window, "src/feature-only.ts:3");
    await clickTerminalRowStart(onlyRow, window);
    await expectPreviewPath(window, "src/feature-only.ts");
    await expect(codePanel(window).getByLabel(/^Worktree: /)).toHaveText("feature");
    const targetLine = codePanel(window).getByRole("group", { name: "Line 3", exact: true });
    await expect(targetLine).toHaveAttribute("aria-current", "true");
    await expect(targetLine).toContainText("feature target");

    // どちらにもあるファイルは、選んでいる worktree を先頭にして選ばせる。
    await worktreeRow(window, "feature").click();
    const sharedRow = await printInAgent(window, "src/shared.ts:2");
    await clickTerminalRowStart(sharedRow, window);
    const choice = window.getByRole("menu", { name: "Open src/shared.ts in worktree" });
    await expect(choice.getByRole("menuitem")).toHaveText([/^feature/, /^main/]);
    await choice.getByRole("menuitem", { name: /^main/ }).click();
    await expectPreviewPath(window, "src/shared.ts");
    await expect(codePanel(window).getByLabel(/^Worktree: /)).toHaveText("main");
    await expect(codePanel(window).getByRole("group", { name: "Line 2", exact: true })).toHaveAttribute(
      "aria-current",
      "true",
    );
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic のターミナルの worktree の中を指すパスはその worktree で、外を指す絶対パスは External として開く", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  const outsideDir = await mkdtemp(path.join(tmpdir(), "yuru-e2e-link-outside-"));
  try {
    const repoDir = await createCommittedRepo(context, { "README.md": "main readme\n" });
    // yuru CLI と同じく、repo の下の .yuru/worktrees に作る。
    const feature = path.join(repoDir, ".yuru", "worktrees", "feature");
    git(["worktree", "add", "-b", "feature", feature], repoDir);
    await writeFile(path.join(feature, "README.md"), "feature readme\n");
    await writeFile(path.join(outsideDir, "notes.md"), "outside notes\n");
    const launched = await launchTopicSession(context, repoDir, [feature]);
    app = launched.app;
    const window = launched.window;

    // repo のルートから辿ると feature の中に入る相対パス。
    const nestedRow = await printInAgent(window, ".yuru/worktrees/feature/README.md");
    await clickTerminalRowStart(nestedRow, window);
    await expectPreviewPath(window, "README.md");
    await expect(codePanel(window).getByLabel(/^Worktree: /)).toHaveText("feature");
    await expect(codePanel(window)).toContainText("feature readme");

    // main の中の絶対パス。
    const absoluteRow = await printInAgent(window, `${repoDir}/README.md`);
    await clickTerminalRowStart(absoluteRow, window);
    await expect(codePanel(window).getByLabel(/^Worktree: /)).toHaveText("main");
    await expect(codePanel(window)).toContainText("main readme");

    // どの worktree にも入らない絶対パス。
    const outsideRow = await printInAgent(window, `${outsideDir}/notes.md`);
    await clickTerminalRowStart(outsideRow, window);
    await expect(codePanel(window).getByLabel("Worktree: External")).toBeVisible();
    await expect(codePanel(window)).toContainText("outside notes");
  } finally {
    await closeYuru(app);
    await rm(outsideDir, { recursive: true, force: true });
    await context.cleanup();
  }
});

test("topic のターミナルで worktree の外のパスをクリックしたときだけ、ブックマークに 1 度だけ加わる", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "README.md": "main readme\n" });
    const outsideBase = await mkdtemp(path.join(tmpdir(), "yuru-e2e-link-bookmark-"));
    context.addCleanupDir(outsideBase);
    const notePath = path.join(outsideBase, "notes.md");
    const logsDir = path.join(outsideBase, "logs");
    await writeFile(notePath, "outside notes\n");
    await mkdir(logsDir);
    const launched = await launchTopicSession(context, repoDir);
    app = launched.app;
    const window = launched.window;
    const items = bookmarkList(window).getByRole("listitem");

    // コードパネルで端末が狭くなると、入力の echo が折り返して次の行のパスとつながる。閉じてから出力させる。
    const closeCodePanel = () =>
      codePanel(window).getByRole("button", { name: "Close code panel" }).click();

    // 中のパスを開いても加わらない。
    await clickTerminalRowStart(await printInAgent(window, `${repoDir}/README.md`), window);
    await expectPreviewPath(window, "README.md");
    await closeCodePanel();

    await clickTerminalRowStart(await printInAgent(window, `${notePath}:1`), window);
    await expect(codePanel(window)).toContainText("outside notes");
    await expect(items).toHaveCount(1);
    await expect(items.getByTitle(notePath, { exact: true })).toContainText("notes.md");
    await closeCodePanel();

    await clickTerminalRowStart(await printInAgent(window, `${logsDir}/`), window);
    await expect(
      visibleWorktreeView(window).getByRole("tree", { name: logsDir, exact: true }),
    ).toBeVisible();
    await expect(items).toHaveCount(2);
    await expect(items.nth(1).getByTitle(logsDir, { exact: true })).toContainText("logs");

    // 名前を変えた後にもう一度クリックしても、増えず、並びも名前も変わらない。
    await items.first().getByRole("button", { name: "Rename bookmark" }).click();
    await window.keyboard.press("ControlOrMeta+a");
    await window.keyboard.type("My notes");
    await window.keyboard.press("Enter");
    await expect(items.first()).toContainText("My notes");
    await clickTerminalRowStart(await printInAgent(window, `${notePath}:1`), window);
    await expectPreviewPath(window, notePath);
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText("My notes");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic のターミナルで ~/ で始まるファイルとディレクトリを開ける", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "README.md": "main readme\n" });
    const claudeDir = path.join(context.tmpHome, ".claude");
    const claudeNote = path.join(claudeDir, "plans", "note.md");
    await mkdir(path.dirname(claudeNote), { recursive: true });
    await writeFile(claudeNote, "first line\nhome note target\n");
    const launched = await launchTopicSession(context, repoDir);
    app = launched.app;
    const window = launched.window;

    const dirRow = await printInAgent(window, "~/.claude/");
    await clickTerminalRowStart(dirRow, window);
    const sessionView = visibleWorktreeView(window);
    await expect(sessionView.getByRole("tree", { name: claudeDir, exact: true })).toBeVisible();
    await expect(sessionView.getByRole("treeitem", { name: "plans", exact: true })).toBeVisible();

    const fileRow = await printInAgent(window, "~/.claude/plans/note.md:2");
    await clickTerminalRowStart(fileRow, window);
    await expectPreviewPath(window, claudeNote);
    await expect(codePanel(window).getByLabel("Worktree: External")).toBeVisible();
    await expect(codePanel(window)).toContainText("home note target");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("TUI が文中から複数行に描画したファイルパスの先頭行からプレビューできる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const filePath = `src/${"nested_".repeat(25)}terminal_link_target.ts`;
    const repoDir = await createCommittedRepo(context, {
      [filePath]: "export const wrappedLinkTarget = true;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await openMainTerminal(window);
    await window.locator(".xterm").click();
    await window.keyboard.type(
      `P=${filePath}; W=$((COLUMNS/2)); W1=$((W-5)); WN=$((W-2)); printf 'open %s\\n' "\${P:0:$W1}"; R="\${P:$W1}"; while (( \${#R} > WN )); do printf '  %s\\n' "\${R:0:$WN}"; R="\${R:$WN}"; done; printf '  %s\\n' "$R"`,
    );
    await window.keyboard.press("Enter");

    const linkRow = window.locator(".xterm-rows > div", { hasText: "open src/" }).last();
    await expect(linkRow).toBeVisible({ timeout: 10_000 });
    const box = await linkRow.boundingBox();
    if (!box) {
      throw new Error("Wrapped file link row is not visible");
    }
    const x = box.x + 60;
    const y = box.y + box.height / 2;
    await window.mouse.move(x, y);
    await expect(window.locator(".xterm-screen")).toHaveClass(/xterm-cursor-pointer/);
    await window.mouse.click(x, y);

    await expectPreviewPath(window, filePath);
    await expect(codePanel(window).getByRole("code")).toContainText("wrappedLinkTarget");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ターミナルのディレクトリパスをクリックすると Files でそのディレクトリを開く", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/nested/target/leaf.ts": "export const leaf = true;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await openMainTerminal(window);
    const sessionView = visibleWorktreeView(window);
    const filesTab = sessionView.getByRole("tab", { name: "Files", exact: true });
    const treeRow = (name: string) => sessionView.getByRole("treeitem", { name, exact: true });
    await window.locator(".xterm").click();

    // 相対パスは末尾の `/` でディレクトリと分かる形にする。echo された入力行と出力行が
    // 同じテキストにならないよう、printf で組み立てる。
    await window.keyboard.type("printf '%s/target/\\n' src/nested");
    await window.keyboard.press("Enter");
    const relativeRow = window.locator(".xterm-rows > div", { hasText: "src/nested/target/" });
    await expect(relativeRow).toBeVisible({ timeout: 10_000 });
    await clickTerminalRowStart(relativeRow, window);

    await expect(filesTab).toHaveAttribute("aria-selected", "true");
    await expect(treeRow("target")).toBeVisible();
    await expect(treeRow("leaf.ts")).toBeVisible();

    // Files を開いたまま、畳んだ同じディレクトリをもう一度開く。
    await treeRow("target").click();
    await expect(treeRow("leaf.ts")).toHaveCount(0);
    await clickTerminalRowStart(relativeRow, window);
    await expect(treeRow("leaf.ts")).toBeVisible();

    // worktree 内の絶対パス。
    await sessionView.getByTitle("Collapse all directories").click();
    await sessionView.getByRole("tab", { name: "Changes", exact: true }).click();
    await window.locator(".xterm").click();
    await window.keyboard.type("printf '%s/src/nested\\n' \"$PWD\"");
    await window.keyboard.press("Enter");
    const absoluteRow = window.locator(".xterm-rows > div", { hasText: `${repoDir}/src/nested` });
    await expect(absoluteRow).toBeVisible({ timeout: 10_000 });
    await clickTerminalRowStart(absoluteRow, window);

    await expect(filesTab).toHaveAttribute("aria-selected", "true");
    await expect(treeRow("target")).toBeVisible();
    await expect(treeRow("leaf.ts")).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ターミナルで worktree 外のディレクトリをクリックすると Files にそのディレクトリのツリーを一時的に表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/app.ts": "export const app = true;\n",
    });
    const outsideBase = await mkdtemp(path.join(tmpdir(), "yuru-e2e-outside-"));
    context.addCleanupDir(outsideBase);
    const outsideDir = path.join(outsideBase, "out");
    await mkdir(path.join(outsideDir, "logs"), { recursive: true });
    await writeFile(path.join(outsideDir, "a.md"), "# outside\n");
    await writeFile(path.join(outsideDir, "logs", "run.log"), "run\n");
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await openMainTerminal(window);
    const sessionView = visibleWorktreeView(window);
    const filesTab = sessionView.getByRole("tab", { name: "Files", exact: true });
    const treeRow = (name: string) => sessionView.getByRole("treeitem", { name, exact: true });
    const externalTree = sessionView.getByRole("tree", { name: outsideDir, exact: true });

    // worktree のツリーで開いたディレクトリが、外のツリーを閉じた後も開いたままか確かめる。
    await filesTab.click();
    await treeRow("src").click();
    await expect(treeRow("app.ts")).toBeVisible();

    // echo された入力行に同じパスが出ないよう、printf で組み立てる。
    await window.locator(".xterm").click();
    await window.keyboard.type(`printf '%s/%s\\n' ${outsideBase} out`);
    await window.keyboard.press("Enter");
    const outsideRow = window.locator(".xterm-rows > div", { hasText: outsideDir }).first();
    await expect(outsideRow).toBeVisible({ timeout: 10_000 });
    await clickTerminalRowStart(outsideRow, window);

    await expect(externalTree).toBeVisible();
    await expect(treeRow("logs")).toBeVisible();
    await expect(treeRow("a.md")).toBeVisible();
    await expect(treeRow("src")).toBeHidden();

    // ファイルは絶対パスでプレビューに開く。
    await treeRow("a.md").click();
    await expectPreviewPath(window, path.join(outsideDir, "a.md"));
    await expect(treeRow("a.md")).toHaveAttribute("aria-selected", "true");

    // ディスクの変更に追従する。
    await writeFile(path.join(outsideDir, "b.md"), "b\n");
    await expect(treeRow("b.md")).toBeVisible();

    // 表示中のツリーの中のディレクトリは、ルートを変えずにそのツリーの中で開く。
    await window.locator(".xterm").click();
    await window.keyboard.type(`printf '%s/%s\\n' ${outsideDir} logs`);
    await window.keyboard.press("Enter");
    const logsRow = window.locator(".xterm-rows > div", { hasText: `${outsideDir}/logs` });
    await expect(logsRow).toBeVisible({ timeout: 10_000 });
    await clickTerminalRowStart(logsRow, window);
    await expect(treeRow("run.log")).toBeVisible();
    await expect(externalTree).toBeVisible();

    // ✕ で worktree のツリーに戻る。
    await sessionView.getByRole("button", { name: "Close and show worktree files" }).click();
    await expect(externalTree).toHaveCount(0);
    await expect(treeRow("app.ts")).toBeVisible();

    // 表示中のディレクトリが消えたら、✕ と同じく閉じる。
    await clickTerminalRowStart(outsideRow, window);
    await expect(treeRow("a.md")).toBeVisible();
    await rm(outsideDir, { recursive: true, force: true });
    await expect(externalTree).toHaveCount(0);
    await expect(treeRow("app.ts")).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("renderer の window.open は子ウインドウも外部ブラウザも開かない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await stubOpenExternal(app);

    await expect(sidebar(window)).toBeVisible();
    const opened = await window.evaluate(() => window.open("https://example.com/window-open"));

    expect(opened).toBeNull();
    expect(await openedExternalUrls(app)).toEqual([]);
    expect(app.windows()).toHaveLength(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
