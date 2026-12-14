import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import {
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  explorerPanel,
  launchWindow,
  openMainTerminal,
  registerRepo,
  sidebar,
  writeFiles,
} from "./helpers";

test("初期表示ではターミナルの幅を保ったまま右ペインが広い", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);

    await expect(explorerPanel(window)).toBeVisible();
    expect(await elementWidth(explorerPanel(window))).toBe(375);
    expect(await elementWidth(window.getByRole("main"))).toBe(758);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("サイドバーのリサイズで幅が clamp 範囲内で変わる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const sidebarPanel = sidebar(window);
    const before = await elementWidth(sidebarPanel);
    await dragHandle(window, window.getByRole("separator", { name: "Resize sidebar" }), 70, 0);
    const after = await elementWidth(sidebarPanel);

    expect(after).toBeGreaterThan(before);
    expect(after).toBeGreaterThanOrEqual(220);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("worktree が多い時も左ペインの repo 一覧をスクロールできる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    for (let index = 0; index < 18; index += 1) {
      await createGitWorktree(context, repoDir, `long-list-${index.toString().padStart(2, "0")}`);
    }
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const repoList = sidebar(window).getByRole("list", { name: "Repos" });
    await expect(repoList).toBeVisible();
    const scrollState = await repoList.evaluate((element) => {
      element.scrollTop = 0;
      element.scrollTop = element.scrollHeight;
      return {
        clientHeight: element.clientHeight,
        scrollHeight: element.scrollHeight,
        scrollTop: element.scrollTop,
      };
    });

    expect(scrollState.scrollHeight).toBeGreaterThan(scrollState.clientHeight);
    expect(scrollState.scrollTop).toBeGreaterThan(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Changes パネルのリサイズで幅が変わる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);

    const changesPanel = explorerPanel(window);
    const before = await elementWidth(changesPanel);
    await dragHandle(window, window.getByRole("separator", { name: "Resize explorer" }), -80, 0);
    const after = await elementWidth(changesPanel);

    expect(after).toBeGreaterThan(before);
    expect(after).toBeGreaterThanOrEqual(220);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("右ペインを最小まで縮めるとタブがアイコンになり、はみ出さない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);

    const changesPanel = explorerPanel(window);
    const tabs = explorerPanel(window).getByRole("tab");
    await expect(tabs.filter({ hasText: "Bookmarks" })).toHaveCount(1);

    // ハンドルを右へ動かすと右ペインが縮む。下限の 220px まで送る。
    await dragHandle(window, window.getByRole("separator", { name: "Resize explorer" }), 300, 0);
    expect(await elementWidth(changesPanel)).toBe(220);

    // ラベルがアイコンに替わり、4 つのタブがパネルの中に収まっている。
    await expect(tabs).toHaveCount(4);
    await expect(tabs.locator("svg")).toHaveCount(4);
    await expect(explorerPanel(window).getByRole("tablist", { name: "Panels" })).not.toContainText(
      "Bookmarks",
    );
    const panelRight = await elementRight(changesPanel);
    const lastTabRight = await elementRight(tabs.last());
    expect(lastTabRight).toBeLessThanOrEqual(panelRight);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ラベルは本当に入らなくなるまで残る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);

    // 件数が 1 つも出ていないとき、ラベル付きのタブ列に要るのは 294px。
    // 340px はまだ余裕があるので、ラベルは残る。
    await dragHandle(window, window.getByRole("separator", { name: "Resize explorer" }), 35, 0);
    expect(await elementWidth(explorerPanel(window))).toBe(340);
    await expect(explorerPanel(window).getByRole("tablist", { name: "Panels" })).toContainText(
      "Bookmarks",
    );
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("ラベルを落としても件数は残り、入らなくなって初めて件数も落ちる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "README.md": "# original\n" });
    await writeFiles(repoDir, { "README.md": "# changed\n" });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);

    const changesTab = window.getByRole("tab", { name: "Changes", exact: true });
    await expect(changesTab.getByLabel(/ changed files$/)).toHaveText("1");

    // 最小の 220px ではラベルは入らないが、アイコンと件数なら入る。
    await dragHandle(window, window.getByRole("separator", { name: "Resize explorer" }), 300, 0);
    expect(await elementWidth(explorerPanel(window))).toBe(220);
    await expect(explorerPanel(window).getByRole("tablist", { name: "Panels" })).not.toContainText(
      "Changes",
    );
    await expect(
      explorerPanel(window)
        .getByRole("tablist", { name: "Panels" })
        .getByLabel(/ changed files$/),
    ).toHaveText("1");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("プレビュー分割のリサイズで preview の高さが変わる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# original\n",
    });
    await writeFiles(repoDir, {
      "README.md": "# changed\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);

    await window.getByRole("option", { name: "README.md" }).click();
    await expect(codePanel(window)).toBeVisible();
    const previewPanel = codePanel(window);
    const before = await elementHeight(previewPanel);
    await dragHandle(window, window.getByRole("separator", { name: "Resize code panel" }), 0, 80);
    const after = await elementHeight(previewPanel);

    expect(after).toBeGreaterThan(before);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("HTML プレビューの上までドラッグしても分割を動かせ、離せば止まる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "mock/index.html": "<!doctype html>\n<html><body><p>mock</p></body></html>\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "mock", exact: true }).click();
    await window.getByRole("treeitem", { name: "index.html", exact: true }).click();
    await expect(window.getByTitle(/^Preview of /)).toBeVisible();

    const previewPanel = codePanel(window);
    const before = await elementHeight(previewPanel);
    const box = await window.getByRole("separator", { name: "Resize code panel" }).boundingBox();
    expect(box).not.toBeNull();
    const startX = box!.x + box!.width / 2;
    const startY = box!.y + box!.height / 2;

    // 上へ動かすとポインタは preview の iframe に入る。
    await window.mouse.move(startX, startY);
    await window.mouse.down();
    await window.mouse.move(startX, startY - 80, { steps: 4 });
    await window.mouse.up();
    const afterDrag = await elementHeight(previewPanel);
    expect(afterDrag).toBeLessThan(before);

    // 離した後のポインタ移動では分割は動かない。
    await window.mouse.move(startX, startY + 120, { steps: 4 });
    expect(await elementHeight(previewPanel)).toBe(afterDrag);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

async function dragHandle(
  window: Page,
  handle: Locator,
  deltaX: number,
  deltaY: number,
): Promise<void> {
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  const startX = box!.x + box!.width / 2;
  const startY = box!.y + box!.height / 2;
  await window.mouse.move(startX, startY);
  await window.mouse.down();
  await window.mouse.move(startX + deltaX, startY + deltaY, { steps: 4 });
  await window.mouse.up();
}

async function elementWidth(locator: Locator): Promise<number> {
  return locator.evaluate((element) => element.getBoundingClientRect().width);
}

async function elementRight(locator: Locator): Promise<number> {
  return locator.evaluate((element) => element.getBoundingClientRect().right);
}

async function elementHeight(locator: Locator): Promise<number> {
  return locator.evaluate((element) => element.getBoundingClientRect().height);
}
