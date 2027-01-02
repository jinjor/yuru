import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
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
  openTopicTerminal,
  registerRepo,
  seedTopics,
  selectTopicWorktree,
  visibleWorktreeView,
  writeFiles,
} from "./helpers";

// 編集アイコン (表示モードの切り替えの右端 = 編集)。無効な時は名前が無効の理由になる。
function editButton(window: Page, name = "Edit") {
  return codePanel(window)
    .getByRole("group", { name: "View mode" })
    .getByRole("button", { name, exact: true });
}

test("編集モードで編集するとディスクへ自動保存され、ガターと overview ruler に変更行が出る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "src/app.ts": "export const a = 1;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "src", exact: true }).click();
    await window.getByRole("treeitem", { name: "app.ts", exact: true }).click();
    await expectPreviewPath(window, "src/app.ts");

    await editButton(window).click();
    await expect(window.locator(".cm-editor")).toBeVisible();
    await expect(window.locator(".cm-content")).toContainText("export const a = 1;");

    await window.locator(".cm-content").click();
    await window.keyboard.press("Meta+A");
    await window.keyboard.type("export const edited = true;");

    // debounce 後に作業ツリーのファイルへ書き込まれる
    await expect
      .poll(() => readFileSync(path.join(repoDir, "src/app.ts"), "utf8"), { timeout: 7_000 })
      .toContain("export const edited = true;");

    // 変更の印は見た目だけのもの (aria-hidden) なので、種類を表す data 属性で探す。
    // 行番号の横のガターと、スクロールバーの上の帯の両方に出る。
    await expect(window.locator('.cm-gutters [data-change-kind="added"]').first()).toBeVisible();
    await expect(
      window.locator('.cm-editor > [aria-hidden="true"] > [data-kind="added"]').first(),
    ).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("編集モードでも Cmd+F で文字列を検索できる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "find.txt": [
        "first needle",
        ...Array.from({ length: 80 }, () => "filler"),
        "last NEEDLE",
      ].join("\n"),
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "find.txt", exact: true }).click();
    await expectPreviewPath(window, "find.txt");
    await editButton(window).click();
    await expect(window.locator(".cm-editor")).toBeVisible();

    await window.keyboard.press("Meta+F");
    await expect(window.getByPlaceholder("Find", { exact: true })).toBeFocused();
    await window.getByPlaceholder("Find", { exact: true }).fill("needle");

    await expect(window.getByRole("status", { name: "Find status" })).toHaveText("1/2");
    await expect(codePanel(window).locator('mark[aria-current="true"]')).toHaveText("needle");

    await window.keyboard.press("Enter");
    await expect(window.getByRole("status", { name: "Find status" })).toHaveText("2/2");
    await expect(codePanel(window).locator('mark[aria-current="true"]')).toHaveText("NEEDLE");

    await window.keyboard.press("Escape");
    await expect(window.getByPlaceholder("Find", { exact: true })).toBeHidden();
    await expect(codePanel(window).locator("mark")).toHaveCount(0);
    await expect(window.locator(".cm-content")).toBeFocused();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("staged 差分では編集が無効で、unstaged からは作業ツリーを編集できる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "note.txt": "v1\n" });
    // HEAD=v1, index=v2, 作業ツリー=v3 と 3 者をずらす
    await writeFiles(repoDir, { "note.txt": "v2\n" });
    git(["add", "note.txt"], repoDir);
    await writeFiles(repoDir, { "note.txt": "v3\n" });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const stagedSection = window.getByRole("group", { name: "Staged", exact: true });
    const unstagedSection = window.getByRole("group", { name: "Unstaged", exact: true });

    // staged (HEAD ↔ index) を開くと、index を見ているので編集は無効
    await stagedSection.getByRole("option", { name: "note.txt" }).click();
    await expect(window.getByRole("insertion")).toContainText("v2");
    await expect(editButton(window, "Switch to the unstaged diff to edit")).toBeDisabled();

    // unstaged (index ↔ 作業ツリー) からは編集でき、エディタは作業ツリー (v3) を出す
    await unstagedSection.getByRole("option", { name: "note.txt" }).click();
    await expect(editButton(window)).toBeEnabled();
    await editButton(window).click();
    await expect(window.locator(".cm-content")).toContainText("v3");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("種類が不明なバイナリファイルは編集時に拒否する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "README.md": "# e2e\n" });
    writeFileSync(
      path.join(repoDir, "logo.bin"),
      Buffer.from([0x89, 0x50, 0x00, 0x4e, 0x00, 0x47]),
    );
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "logo.bin", exact: true }).click();
    await expectPreviewPath(window, "logo.bin");

    await expect(codePanel(window)).toContainText("Binary preview is not available");
    await editButton(window).click();
    await expect(
      codePanel(window).getByText("Binary files cannot be edited", { exact: true }),
    ).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("削除済みファイルは編集に入れず、保存でも復活しない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "gone.txt": "bye\n" });
    await rm(path.join(repoDir, "gone.txt"));
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const changeItem = window.getByRole("option", { name: "gone.txt" });
    await expect(changeItem).toContainText("D", { timeout: 10_000 });
    await changeItem.click();
    await expectPreviewPath(window, "gone.txt");

    await editButton(window).click();
    await expect(codePanel(window)).toContainText("no longer exists");

    // 削除済みファイルを保存で復活させていない
    expect(existsSync(path.join(repoDir, "gone.txt"))).toBe(false);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("編集モードは worktree の再表示時に非表示中のファイル更新を読み直す", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "app.ts": "export const value = 'before';\n",
    });
    const otherWorktree = await createGitWorktree(context, repoDir, "edit-hidden");
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "edit-hidden", worktrees: [{ worktreePath: otherWorktree }] }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);
    const sessionView = visibleWorktreeView(window);
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("treeitem", { name: "app.ts", exact: true }).click();
    await editButton(window).click();
    await expect(sessionView.locator(".cm-content")).toContainText("'before'");

    await selectTopicWorktree(window, "edit-hidden", "edit-hidden");
    await expect(sessionView.locator(".cm-content")).toHaveCount(0);
    writeFileSync(path.join(repoDir, "app.ts"), "export const value = 'after';\n");
    await openTopicTerminal(window);
    await expect(sessionView.locator(".cm-content")).toContainText("'after'");
    expect(readFileSync(path.join(repoDir, "app.ts"), "utf8")).toContain("'after'");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
