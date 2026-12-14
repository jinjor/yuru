import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  expectPreviewPath,
  git,
  launchWindow,
  openMainTerminal,
  pushLiveValue,
  recordLiveSubscriptions,
  registerRepo,
  sidebar,
  visibleWorktreeView,
  worktreeCard,
} from "./helpers";
import { toWorktreeId } from "../../src/main/services/worktrees/worktree-identity";

// 実ブラウザを開かないよう shell.openExternal を記録用スタブに差し替える。
async function stubOpenExternal(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __openedExternalUrls?: string[] }).__openedExternalUrls = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
}

function openedExternalUrls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(
    () => (globalThis as { __openedExternalUrls?: string[] }).__openedExternalUrls ?? [],
  );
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

test("standalone terminal の URL は Bookmarks に追加されない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await openMainTerminal(window);
    await window.locator(".xterm").click();
    await window.keyboard.type("H=http; printf '%s://127.0.0.1:1/from-terminal\\n' \"$H\"");
    await window.keyboard.press("Enter");
    await expect(
      window.locator(".xterm-rows > div", {
        hasText: "http://127.0.0.1:1/from-terminal",
      }),
    ).toBeVisible({ timeout: 10_000 });

    await window.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await expect(window.getByText("No bookmarks", { exact: true })).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ターミナルの全角括弧内の URL をクリックすると括弧や後続文を含めずに開いて Bookmarks に登録する", async () => {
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
    // リンクテキストをシェル変数で組み立て、echo された入力行が出力行と
    // 同じテキストにならないようにする（クリック対象の行を一意にするため）。
    await window.keyboard.type("H=http; printf '（%s://example.com/clicked）。後続文\\n' \"$H\"");
    await window.keyboard.press("Enter");
    const linkRow = window.locator(".xterm-rows > div", {
      hasText: "http://example.com/clicked",
    });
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

    await expect.poll(() => openedExternalUrls(app!)).toEqual(["http://example.com/clicked"]);
    await window.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    const bookmarks = window.getByRole("list", { name: "Bookmarks" });
    await expect(bookmarks.getByRole("listitem")).toHaveCount(1);
    await expect(bookmarks).toContainText("http://example.com/clicked");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ターミナルで #番号をクリックすると現在の GitHub Issue / PR を開いて Bookmarks に登録する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    git(["remote", "add", "origin", "https://github.com/jinjor/yuru.git"], repoDir);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await stubOpenExternal(app);

    await openMainTerminal(window);
    await window.locator(".xterm").click();
    await window.keyboard.type("N=75; printf '#%s\\n' \"$N\"");
    await window.keyboard.press("Enter");
    const referenceRow = window.locator(".xterm-rows > div", { hasText: "#75" });
    await expect(referenceRow).toBeVisible({ timeout: 10_000 });

    await clickTerminalRowStart(referenceRow, window);

    const expectedUrl = "https://github.com/jinjor/yuru/pull/75";
    await expect.poll(() => openedExternalUrls(app!)).toEqual([expectedUrl]);
    await window.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    const bookmark = window
      .getByRole("list", { name: "Bookmarks" })
      .getByRole("listitem")
      .filter({ hasText: expectedUrl });
    await expect(bookmark).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Terminal ヘッダの PR をクリックすると Bookmarks に登録する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "bookmark-pr");
    const repoId = await registerRepo(context, repoDir, [{ worktreePath }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await recordLiveSubscriptions(app, window);
    await stubOpenExternal(app);
    await worktreeCard(window, "bookmark-pr").click();

    const pullRequestUrl = "http://127.0.0.1:1/pull/74";
    const worktreeId = toWorktreeId(repoId, worktreePath);
    const sessionView = visibleWorktreeView(window);
    const pullRequestBadge = window.getByRole("main").getByRole("button", { name: "Open #74" });
    // 開いた WorktreeView が PR を購読し始めるまでは、送っても届かない。届くまで送り直す。
    await expect(async () => {
      await pushLiveValue(app!, "worktrees:pullRequest", [worktreeId], {
        kind: "pr",
        number: 74,
        state: "open",
        isApproved: false,
        url: pullRequestUrl,
      });
      await expect(pullRequestBadge).toBeVisible({ timeout: 1000 });
    }).toPass();
    await pullRequestBadge.click();

    await expect.poll(() => openedExternalUrls(app!)).toEqual([pullRequestUrl]);
    await sessionView.getByRole("tab", { name: "Bookmarks", exact: true }).click();
    await expect(
      sessionView
        .getByRole("list", { name: "Bookmarks" })
        .getByRole("listitem")
        .filter({ hasText: pullRequestUrl }),
    ).toHaveCount(1);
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
