import { execFileSync } from "node:child_process";
import path from "node:path";
import {
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright/test";
import {
  closeYuru,
  codePanel,
  codeSearch,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  expectPreviewPath,
  explorerPanel,
  git,
  launchWindow,
  openTopicTerminal,
  registerRepo,
  seedTopics,
  selectTopicWorktree,
  visibleWorktreeView,
  writeFiles,
  type E2eContext,
} from "./helpers";

const filler = Array.from({ length: 80 }, (_, index) => `// filler ${index}`).join("\n");

const projectFiles = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: { strict: true, types: [], module: "esnext", moduleResolution: "bundler" },
    include: ["src"],
  }),
  // 定義は 82 行目
  "src/lib.ts": `${filler}\n\nexport function target(n: number) {\n  return n;\n}\n`,
  "src/app.ts": [
    'import { target } from "./lib";',
    "const local = target(1);",
    "target(local);",
    ...Array.from({ length: 60 }, (_, index) => `// app ${index}`),
    "target(3);",
    "",
  ].join("\n"),
};

async function withYuru(
  files: Record<string, string>,
  run: (session: {
    app: ElectronApplication;
    context: E2eContext;
    repoDir: string;
    window: Page;
  }) => Promise<void>,
  prepare: (repoDir: string, context: E2eContext) => Promise<void> = async () => {},
): Promise<void> {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, files);
    await prepare(repoDir, context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    await run({ app, context, repoDir, window: launched.window });
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
}

async function openFile(window: Page, directory: string, name: string): Promise<void> {
  const view = visibleWorktreeView(window);
  await view.getByRole("tab", { name: "Files", exact: true }).click();
  const file = view.getByRole("treeitem", { name, exact: true });
  if (!(await file.isVisible())) {
    await view.getByRole("treeitem", { name: directory, exact: true }).click();
  }
  await file.click();
  await expectPreviewPath(window, `${directory}/${name}`);
}

function codeLine(window: Page, line: number): Locator {
  return codePanel(window).getByRole("group", { name: `Line ${line}`, exact: true });
}

// 行の中で text が最初に出てくるところの、真ん中の座標。
async function locateText(row: Locator, text: string): Promise<{ x: number; y: number }> {
  await row.scrollIntoViewIfNeeded();
  await expect(row).toContainText(text);
  return await row.evaluate((element, searched) => {
    const code = element.lastElementChild ?? element;
    const offset = code.textContent?.indexOf(searched) ?? -1;
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let start = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (offset < start + length) {
        const range = document.createRange();
        range.setStart(node, offset - start);
        range.setEnd(node, Math.min(length, offset - start + searched.length));
        const rect = range.getBoundingClientRect();
        return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      }
      start += length;
    }
    throw new Error(`${searched} is not in the line`);
  }, text);
}

async function commandClick(window: Page, row: Locator, text: string): Promise<void> {
  const { x, y } = await locateText(row, text);
  await window.mouse.move(x, y);
  await window.keyboard.down("Meta");
  await window.mouse.click(x, y);
  await window.keyboard.up("Meta");
}

function linkedText(window: Page): Promise<string | null> {
  return window.evaluate(() => {
    const [range] = CSS.highlights.get("code-symbol-link") ?? [];
    return range ? range.toString() : null;
  });
}

// OS のメニューは操作できないので、出そうとしたメニューを控え、choose の項目を選んだことにする。
async function stubContextMenu(app: ElectronApplication, choose: string | null): Promise<void> {
  await app.evaluate(({ Menu }, label) => {
    const shown: { label: string; enabled: boolean }[][] = [];
    Object.assign(globalThis, { shownMenus: shown });
    Menu.prototype.popup = function popup(this: Electron.Menu, options) {
      shown.push(this.items.map((item) => ({ label: item.label, enabled: item.enabled })));
      const item = this.items.find((candidate) => candidate.label === label);
      if (item?.enabled) {
        item.click();
      }
      options?.callback?.();
    };
  }, choose);
}

function shownMenus(app: ElectronApplication): Promise<{ label: string; enabled: boolean }[][]> {
  return app.evaluate(
    () =>
      (globalThis as unknown as { shownMenus: { label: string; enabled: boolean }[][] }).shownMenus,
  );
}

async function findReferences(window: Page, row: Locator, text: string): Promise<void> {
  const { x, y } = await locateText(row, text);
  await window.mouse.click(x, y, { button: "right" });
}

function referencesPane(window: Page): Locator {
  return explorerPanel(window).getByRole("region", { name: "References" });
}

function referencesStatus(window: Page): Locator {
  return referencesPane(window).getByRole("status", { name: "References status" });
}

// appPid の子孫で動いている解析サーバー。
function languageServerPids(appPid: number): number[] {
  const processes = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf-8" })
    .split("\n")
    .map((line) => line.trim().split(/\s+/));
  return processes
    .filter(([, ppid, ...command]) => Number(ppid) === appPid && command.includes("--lsp"))
    .map(([pid]) => Number(pid));
}

test("Cmd+ホバーで識別子に下線を引き、Cmd+クリックで定義へ移る", async () => {
  await withYuru(projectFiles, async ({ window }) => {
    await openTopicTerminal(window);
    await openFile(window, "src", "app.ts");

    const { x, y } = await locateText(codeLine(window, 2), "target");
    await window.mouse.move(x, y);
    expect(await linkedText(window)).toBeNull();
    await window.keyboard.down("Meta");
    await expect.poll(() => linkedText(window)).toBe("target");
    // キーワードと行番号の上では引かない
    const keyword = await locateText(codeLine(window, 2), "const");
    await window.mouse.move(keyword.x, keyword.y);
    await expect.poll(() => linkedText(window)).toBeNull();
    const rowBox = await codeLine(window, 2).boundingBox();
    await window.mouse.move((rowBox?.x ?? 0) + 5, y);
    expect(await linkedText(window)).toBeNull();
    await window.mouse.move(x, y);
    await expect.poll(() => linkedText(window)).toBe("target");
    await window.keyboard.up("Meta");
    await expect.poll(() => linkedText(window)).toBeNull();

    // 普通のクリックは行を選ぶだけ
    await window.mouse.click(x, y);
    await expectPreviewPath(window, "src/app.ts");
    await expect(codeLine(window, 2).getByRole("note", { name: "Blame" })).toBeVisible();

    await commandClick(window, codeLine(window, 2), "target");
    await expectPreviewPath(window, "src/lib.ts");
    await expect(codeLine(window, 82)).toHaveAttribute("aria-current", "true");
    await expect(codeLine(window, 82)).toBeInViewport();
    // 右ペインは動かない
    await expect(
      explorerPanel(window).getByRole("tab", { name: "Files", exact: true, selected: true }),
    ).toBeVisible();

    // 定義そのものには下線が付かず移らない。同じファイルの中へは移る
    const definitionPos = await locateText(codeLine(window, 82), "target");
    await window.mouse.move(definitionPos.x, definitionPos.y);
    await window.keyboard.down("Meta");
    await window.waitForTimeout(250);
    expect(await linkedText(window)).toBeNull();
    await window.keyboard.up("Meta");
    await commandClick(window, codeLine(window, 82), "target");
    await commandClick(window, codeLine(window, 83), "n;");
    await expectPreviewPath(window, "src/lib.ts");
    await expect(codeLine(window, 82)).toHaveAttribute("aria-current", "true");
  });
});

test("import のパスから移り、検索の強調や同じ行への移り直しでもずれない", async () => {
  await withYuru(projectFiles, async ({ window }) => {
    await openTopicTerminal(window);
    await openFile(window, "src", "app.ts");

    // 強調で文字の要素が分かれていても、語の全体が起点になる
    await codeLine(window, 2).click();
    await window.keyboard.press("Meta+F");
    await window.getByPlaceholder("Find").fill("arge");
    await expect(codePanel(window).locator("mark").first()).toBeVisible();
    const { x, y } = await locateText(codeLine(window, 2), "target");
    await window.mouse.move(x, y);
    await window.keyboard.down("Meta");
    await expect.poll(() => linkedText(window)).toBe("target");
    await window.keyboard.up("Meta");

    await commandClick(window, codeLine(window, 3), "local");
    await expect(codeLine(window, 2)).toHaveAttribute("aria-current", "true");
    // スクロールしてから同じ行へ移り直しても、その行が見える
    await codeLine(window, 64).scrollIntoViewIfNeeded();
    await expect(codeLine(window, 2)).not.toBeInViewport();
    await openFile(window, "src", "app.ts");
    await commandClick(window, codeLine(window, 3), "local");
    await expect(codeLine(window, 2)).toBeInViewport();

    await commandClick(window, codeLine(window, 1), "./lib");
    await expectPreviewPath(window, "src/lib.ts");
  });
});

test("参照の一覧から続けて開き、閉じると元の検索に戻る", async () => {
  await withYuru(projectFiles, async ({ app, window }) => {
    await stubContextMenu(app, "Find References");
    await openTopicTerminal(window);

    await window.keyboard.press("Meta+Shift+F");
    await window.getByPlaceholder("Search code").fill("filler");
    const searchStatus = codeSearch(window).getByRole("status", { name: "Search status" });
    await expect(searchStatus).toContainText("80 matches", { timeout: 10_000 });
    const searchList = codeSearch(window).getByRole("listbox");
    await searchList.evaluate((element) => {
      element.scrollTop = 300;
    });
    await openFile(window, "src", "app.ts");

    await findReferences(window, codeLine(window, 2), "target");
    await expect(
      explorerPanel(window).getByRole("tab", { name: "Search", exact: true, selected: true }),
    ).toBeVisible();
    await expect(referencesPane(window)).toContainText("target");
    await expect(referencesStatus(window)).toHaveText("3 references", { timeout: 10_000 });
    await expect(codeSearch(window)).toBeHidden();
    // 自動では移らない
    await expectPreviewPath(window, "src/app.ts");

    const options = referencesPane(window).getByRole("option");
    await expect(options).toHaveText([
      "2const local = target(1);",
      "3target(local);",
      "64target(3);",
    ]);
    await options.nth(2).click();
    await expect(codeLine(window, 64)).toHaveAttribute("aria-current", "true");
    await expect(codeLine(window, 64)).toBeInViewport();
    await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
    await options.nth(0).click();
    await expect(codeLine(window, 2)).toBeInViewport();
    await expect(options).toHaveCount(3);

    // Edit モード中に同じファイルの行を選び直すと View モードへ戻って該当行へ移動する
    await codePanel(window)
      .getByRole("group", { name: "View mode" })
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await expect(codeLine(window, 64)).toHaveCount(0);
    await options.nth(2).click();
    await expect(codeLine(window, 64)).toHaveAttribute("aria-current", "true");
    await expect(codeLine(window, 64)).toBeInViewport();
    await options.nth(0).click();
    await expect(codeLine(window, 2)).toHaveAttribute("aria-current", "true");

    await referencesPane(window).getByRole("button", { name: "Close references" }).click();
    await expect(referencesPane(window)).toHaveCount(0);
    await expect(window.getByPlaceholder("Search code")).toHaveValue("filler");
    await expect(searchStatus).toContainText("80 matches");
    expect(await searchList.evaluate((element) => element.scrollTop)).toBe(300);
    await expect(codeLine(window, 2)).toHaveAttribute("aria-current", "true");

    // Cmd+Shift+F でも検索に戻る。使われていないものは、無いと出す
    await openFile(window, "src", "lib.ts");
    await findReferences(window, codeLine(window, 82), "target");
    await expect(referencesStatus(window)).toHaveText("3 references", { timeout: 10_000 });
    await window.keyboard.press("Meta+Shift+F");
    await expect(referencesPane(window)).toHaveCount(0);
    await expect(window.getByPlaceholder("Search code")).toBeFocused();
  });
});

test("識別子の無いところでは参照検索を選べず、対象外のファイルではメニューを出さない", async () => {
  await withYuru(
    { ...projectFiles, "src/unused.ts": "const unused = 1;\n", "src/notes.txt": "target\n" },
    async ({ app, window }) => {
      await stubContextMenu(app, "Find References");
      await openTopicTerminal(window);
      await openFile(window, "src", "unused.ts");

      await findReferences(window, codeLine(window, 1), "const");
      await expect
        .poll(() => shownMenus(app))
        .toEqual([[{ label: "Find References", enabled: false }]]);
      await expect(referencesPane(window)).toHaveCount(0);

      await findReferences(window, codeLine(window, 1), "unused");
      await expect(referencesStatus(window)).toHaveText("No references", { timeout: 10_000 });

      await openFile(window, "src", "notes.txt");
      const { x, y } = await locateText(codeLine(window, 1), "target");
      await window.mouse.move(x, y);
      await window.keyboard.down("Meta");
      await window.mouse.click(x, y);
      expect(await linkedText(window)).toBeNull();
      await window.keyboard.up("Meta");
      await window.mouse.click(x, y, { button: "right" });
      await expectPreviewPath(window, "src/notes.txt");
      expect(await shownMenus(app)).toHaveLength(2);
    },
  );
});

test("staged の差分では、その本文から探し、同じファイルの中では差分の表示を保つ", async () => {
  await withYuru(
    projectFiles,
    async ({ window }) => {
      await openTopicTerminal(window);
      const view = visibleWorktreeView(window);
      await view.getByRole("tab", { name: /^Changes/ }).click();
      await view
        .getByRole("group", { name: /^Staged/i })
        .getByRole("option", { name: /app\.ts/ })
        .click();
      await expectPreviewPath(window, "src/app.ts");
      // staged の本文では 4 行目が使用箇所。作業ツリーでは行がずれている。
      await expect(codeLine(window, 4)).toContainText("target(stagedOnly)");

      await commandClick(window, codeLine(window, 4), "stagedOnly");
      await expect(codeLine(window, 3)).toHaveAttribute("aria-current", "true");
      await expect(codeLine(window, 4)).toContainText("target(stagedOnly)");

      await commandClick(window, codeLine(window, 4), "target");
      await expectPreviewPath(window, "src/lib.ts");
      await expect(codeLine(window, 82)).toHaveAttribute("aria-current", "true");
    },
    async (repoDir) => {
      const staged = 'import { target } from "./lib";\n\nconst stagedOnly = 1;\ntarget(stagedOnly);\n';
      await writeFiles(repoDir, { "src/app.ts": staged });
      git(["add", "src/app.ts"], repoDir);
      await writeFiles(repoDir, { "src/app.ts": `// 作業ツリーだけの行\n\n\n${staged}` });
    },
  );
});

test("Topic の worktree でも、その worktree の中で定義と参照を探す", async () => {
  const branch = "feature-nav";
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, projectFiles);
    const worktreePath = await createGitWorktree(context, repoDir, branch);
    await writeFiles(worktreePath, { "src/lib.ts": "export function target(n: number) {}\n" });
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "nav", worktrees: [{ worktreePath }] }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const { window } = launched;
    await stubContextMenu(app, "Find References");
    await selectTopicWorktree(window, "nav", path.basename(worktreePath));
    await openFile(window, "src", "app.ts");

    await commandClick(window, codeLine(window, 2), "target");
    await expectPreviewPath(window, "src/lib.ts");
    await expect(codeLine(window, 1)).toHaveAttribute("aria-current", "true");
    await findReferences(window, codeLine(window, 1), "target");
    await expect(referencesStatus(window)).toHaveText("3 references", { timeout: 10_000 });
    await referencesPane(window).getByRole("option").nth(1).click();
    await expectPreviewPath(window, "src/app.ts");
    await expect(codeLine(window, 3)).toHaveAttribute("aria-current", "true");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("アプリを終了すると解析サーバーも終わる", async () => {
  let serverPid: number | undefined;
  await withYuru(projectFiles, async ({ app, window }) => {
    await openTopicTerminal(window);
    await openFile(window, "src", "app.ts");
    const appPid = app.process().pid ?? 0;
    // ファイルを見るだけ、また識別子上で Cmd+F などのショートカットを押しただけでは起動しない
    expect(languageServerPids(appPid)).toEqual([]);
    const { x, y } = await locateText(codeLine(window, 2), "target");
    await window.mouse.move(x, y);
    await window.keyboard.press("Meta+F");
    await window.waitForTimeout(200);
    expect(languageServerPids(appPid)).toEqual([]);
    await window.keyboard.press("Escape");

    await commandClick(window, codeLine(window, 2), "target");
    await expectPreviewPath(window, "src/lib.ts");
    [serverPid] = languageServerPids(appPid);
    expect(serverPid).toBeGreaterThan(0);
  });
  const pids = execFileSync("ps", ["-axo", "pid="], { encoding: "utf-8" }).split(/\s+/);
  expect(pids).not.toContain(String(serverPid));
});
