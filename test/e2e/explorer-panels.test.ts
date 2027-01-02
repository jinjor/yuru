import { execFile } from "node:child_process";
import { readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { expect, test, type ElectronApplication } from "playwright/test";

const execFileAsync = promisify(execFile);
import {
  closeYuru,
  codePanel,
  codeSearch,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  expectPreviewPath,
  fileSearch,
  git,
  launchWindow,
  openTopicTerminal,
  registerRepo,
  seedTopics,
  selectTopicWorktree,
  visibleWorktreeView,
  writeFiles,
} from "./helpers";

test("Files タブで追跡ファイルを表示しクリックしたファイルをプレビューする", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "src/app.ts": "export const needle = 1;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(window.getByRole("treeitem", { name: "README.md", exact: true })).toBeVisible();
    await expect(window.getByRole("treeitem", { name: "src", exact: true })).toBeVisible();

    await writeFiles(repoDir, { "later.txt": "created after Files opened\n" });
    await expect(window.getByRole("treeitem", { name: "later.txt", exact: true })).toBeVisible({
      timeout: 10_000,
    });

    await window.getByRole("treeitem", { name: "src", exact: true }).click();
    await expect(window.getByRole("treeitem", { name: "app.ts", exact: true })).toBeVisible();

    await writeFiles(repoDir, { "after-expand.txt": "root changed after src was loaded\n" });
    await expect(
      window.getByRole("treeitem", { name: "after-expand.txt", exact: true }),
    ).toBeVisible({
      timeout: 10_000,
    });
    await expect(window.getByRole("treeitem", { name: "app.ts", exact: true })).toBeVisible();

    await window.getByRole("treeitem", { name: "app.ts", exact: true }).click();

    await expectPreviewPath(window, "src/app.ts");
    await expect(window.getByRole("code")).toContainText("needle");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("gitignore されたファイルのプレビューも書き換えに追従する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      ".gitignore": "out/\n",
      "README.md": "# e2e\n",
    });
    await writeFiles(repoDir, { "out/result.txt": "first build\n" });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "out", exact: true }).click();
    await expect(
      window.getByRole("treeitem", { name: "result.txt", exact: true }),
    ).toHaveAccessibleDescription("Ignored");
    await window.getByRole("treeitem", { name: "result.txt", exact: true }).click();
    await expectPreviewPath(window, "out/result.txt");
    await expect(window.getByRole("code")).toContainText("first build");

    await writeFiles(repoDir, { "out/result.txt": "second build\n" });
    await expect(window.getByRole("code")).toContainText("second build", {
      timeout: 10_000,
    });
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Files / Search から開いた差分でも Reviewed を切り替えられる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "app.ts": "export const value = 1;\n",
      "stable.ts": "export const stable = true;\n",
    });
    git(["update-ref", "refs/remotes/origin/main", "HEAD"], repoDir);
    git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], repoDir);
    await writeFiles(repoDir, { "app.ts": "export const value = 2;\n" });
    git(["add", "app.ts"], repoDir);
    await writeFiles(repoDir, {
      "app.ts": "export const scopeToggleNeedle = 3;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "stable.ts", exact: true }).click();
    await expectPreviewPath(window, "stable.ts");
    await expect(window.getByRole("button", { name: "Reviewed", exact: true })).toHaveCount(0);

    await window.getByRole("treeitem", { name: "app.ts", exact: true }).click();
    await expectPreviewPath(window, "app.ts");
    // staged と unstaged の両方がある場合は合算せず unstaged (index ↔ worktree) を表示する。
    await expect(window.getByRole("deletion")).toContainText("export const value = 2;");
    const reviewedToggle = window.getByRole("button", { name: "Reviewed", exact: true });
    await expect(reviewedToggle).toHaveAttribute("aria-pressed", "false");
    await expect(reviewedToggle).toBeEnabled();
    await reviewedToggle.click();
    await expect(reviewedToggle).toHaveAttribute("aria-pressed", "true");

    await window.keyboard.press("Meta+Shift+F");
    await window.getByPlaceholder("Search code").fill("scopeToggleNeedle");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toContainText(
      "1 matches",
      {
        timeout: 10_000,
      },
    );
    await codeSearch(window).getByRole("option", { name: "scopeToggleNeedle" }).click();
    await expectPreviewPath(window, "app.ts");
    await expect(reviewedToggle).toHaveAttribute("aria-pressed", "true");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Changes タブで変更ファイルと未追跡ファイルを表示し diff を開く", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# original\n",
      "src/app.ts": "export const stable = true;\n",
    });
    await writeFiles(repoDir, {
      "README.md": "# changed\n",
      "notes.txt": "untracked\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await expect(
      window.getByRole("tab", { name: "Changes", exact: true, selected: true }),
    ).toBeVisible();
    await expect(window.getByRole("option", { name: "README.md" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(window.getByRole("option", { name: "notes.txt" })).toBeVisible();
    await expect(window.getByRole("option", { name: "notes.txt" })).toContainText("U");

    await window.getByRole("option", { name: "README.md" }).click();
    await expectPreviewPath(window, "README.md");
    // 差分のある Markdown は既定で閲覧モード (テキスト差分) で開く。
    await expect(
      window.getByRole("group", { name: "View mode" }).getByTitle("View", { exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(window.getByRole("deletion")).toContainText("# original");
    await expect(window.getByRole("insertion")).toContainText("# changed");

    // Files タブからでも差分のある Markdown は閲覧モード (テキスト差分) で開き、
    // 差分がない Markdown はプレビューモードで開く。
    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "README.md", exact: true }).click();
    await expect(window.getByRole("deletion")).toContainText("# original");
    await expect(window.getByRole("insertion")).toContainText("# changed");

    await writeFiles(repoDir, { "README.md": "# changed again\n" });
    await expect(window.getByRole("insertion")).toContainText("# changed again", {
      timeout: 7_000,
    });

    await window.getByLabel("Close code panel").click();
    await expect(codePanel(window)).toBeHidden();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Markdown プレビューの内容が変わらない定期更新では選択中の文字列を維持する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# before\n\ncopy this text\n",
    });
    await writeFiles(repoDir, {
      "README.md": "# after\n\ncopy this text\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("option", { name: "README.md" }).click();
    await window
      .getByRole("group", { name: "View mode" })
      .getByTitle("Preview", { exact: true })
      .click();
    const paragraph = codePanel(window)
      .getByRole("document", { name: "Markdown preview" })
      .getByText("copy this text", { exact: true });
    await expect(paragraph).toBeVisible();

    const selectedText = await paragraph.evaluate((element) => {
      const selection = getSelection();
      const range = document.createRange();
      range.selectNodeContents(element);
      selection?.removeAllRanges();
      selection?.addRange(range);
      return selection?.toString();
    });
    expect(selectedText).toBe("copy this text");

    await window.waitForTimeout(3_500);
    expect(await window.evaluate(() => getSelection()?.toString())).toBe("copy this text");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Markdown プレビューは frontmatter をメタ情報として表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": `---
title: After
tags:
  - docs
  - preview
---

# Heading
`,
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "README.md", exact: true }).click();

    const document = codePanel(window).getByRole("document", { name: "Markdown preview" });
    const frontmatter = document.getByRole("region", { name: "Frontmatter" });
    await expect(frontmatter).toBeVisible();
    await expect(frontmatter.getByText("Frontmatter", { exact: true })).toHaveCount(0);
    await expect(frontmatter.getByRole("row", { name: /title/ })).toContainText("After");
    await expect(frontmatter.getByRole("row", { name: /tags/ })).toContainText("docs");
    await expect(frontmatter.getByRole("row", { name: /tags/ })).toContainText("preview");
    await expect(document.getByRole("heading", { level: 1, name: "Heading" })).toBeVisible();
    await expect(document.getByRole("heading", { level: 2 })).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("HTML プレビューは相対 CSS / JavaScript を読み込み Yuru 本体から隔離する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# e2e\n",
      "mock/app.js": `
const status = document.querySelector("#status");
let parentAccess = "allowed";
let evalAccess = "allowed";
let storageAccess = "blocked";
try {
  void parent.document;
} catch {
  parentAccess = "blocked";
}
try {
  eval("document.body.dataset.eval = 'ran'");
} catch {
  evalAccess = "blocked";
}
try {
  localStorage.setItem("preview", "kept");
  storageAccess = localStorage.getItem("preview");
} catch (error) {
  storageAccess = error.name;
}
status.textContent =
  "script loaded; api=" + typeof window.yuru +
  "; require=" + typeof require +
  "; process=" + typeof process +
  "; parent=" + parentAccess +
  "; eval=" + evalAccess +
  "; storage=" + storageAccess +
  "; color=" + getComputedStyle(status).color;
`,
      "mock/index.html": `<!doctype html>
<html>
  <head>
    <link rel="stylesheet" href="./style.css">
  </head>
  <body>
    <p id="status">not loaded</p>
    <script src="./app.js"></script>
  </body>
</html>
`,
      "mock/style.css": "#status { color: rgb(12, 34, 56); }\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("treeitem", { name: "mock", exact: true }).click();
    await window.getByRole("treeitem", { name: "index.html", exact: true }).click();

    await expectPreviewPath(window, "mock/index.html");
    const iframe = window.getByTitle(/^Preview of /);
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-same-origin");

    const preview = window.getByTitle(/^Preview of /).contentFrame();
    const status = preview.locator("#status");
    const expected =
      "script loaded; api=undefined; require=undefined; process=undefined; parent=blocked; eval=blocked; storage=kept; color=rgb(12, 34, 56)";
    // color は、ページ自身の CSS が読み込まれたことを、ページのスクリプトが読んで書き出したもの。
    await expect(status).toHaveText(expected);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Files タブには選択中 worktree のファイルだけが出る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "main-dir/main-only.txt": "main\n",
    });
    const taskWorktreePath = await createGitWorktree(context, repoDir, "task-files-only");
    await writeFiles(taskWorktreePath, { "task-dir/task-only.txt": "task\n" });
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "task-files-only", worktrees: [{ worktreePath: taskWorktreePath }] },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const sessionView = visibleWorktreeView(window);
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("treeitem", { name: "main-dir", exact: true }).click();
    await expect(
      sessionView.getByRole("treeitem", { name: "main-only.txt", exact: true }),
    ).toBeVisible();
    await expect(sessionView.getByRole("treeitem", { name: "task-dir", exact: true })).toHaveCount(
      0,
    );

    await selectTopicWorktree(window, "task-files-only", "task-files-only");
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(
      sessionView.getByRole("treeitem", { name: "task-dir", exact: true }),
    ).toBeVisible();
    await expect(
      sessionView.getByRole("treeitem", { name: "main-only.txt", exact: true }),
    ).toHaveCount(0);
    await sessionView.getByRole("treeitem", { name: "task-dir", exact: true }).click();
    await expect(
      sessionView.getByRole("treeitem", { name: "task-only.txt", exact: true }),
    ).toBeVisible();

    await openTopicTerminal(window);
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(
      sessionView.getByRole("treeitem", { name: "main-dir", exact: true }),
    ).toBeVisible();
    // topic の画面は keep-alive されるので、切り替え前の展開状態も残る。
    await expect(
      sessionView.getByRole("treeitem", { name: "main-only.txt", exact: true }),
    ).toBeVisible();
    await expect(sessionView.getByRole("treeitem", { name: "task-dir", exact: true })).toHaveCount(
      0,
    );
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Changed dirs で変更ファイルのディレクトリだけを展開し Collapse all で閉じる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/nested/app.ts": "export const value = 1;\n",
      "README.md": "# stable\n",
    });
    await writeFiles(repoDir, {
      "src/nested/app.ts": "export const value = 2;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await window.getByRole("tab", { name: "Files", exact: true }).click();
    await window.getByRole("button", { name: "Changed dirs" }).click();
    await expect(window.getByRole("treeitem", { name: "src", exact: true })).toBeVisible();
    await expect(window.getByRole("treeitem", { name: "nested", exact: true })).toBeVisible();
    await expect(window.getByRole("treeitem", { name: "app.ts", exact: true })).toBeVisible();

    await window.getByRole("button", { name: "Collapse all" }).click();
    await expect(window.getByRole("treeitem", { name: "app.ts", exact: true })).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("開いたファイルを Files ツリーで展開して表示し、手動の展開と collapse を尊重する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const files = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [
        `dir-${String(index).padStart(2, "0")}/file.txt`,
        `${index}\n`,
      ]),
    );
    files["a-open/kept.txt"] = "kept\n";
    files["z-target/nested/other.ts"] = "export const other = true;\n";
    files["z-target/nested/selected.ts"] = "export const value = 1;\n";
    const repoDir = await createCommittedRepo(context, files);
    await writeFiles(repoDir, {
      "z-target/nested/selected.ts": "export const value = 2;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const filesTab = window.getByRole("tab", { name: "Files", exact: true });
    const changesTab = window.getByRole("tab", { name: "Changes", exact: true });
    await filesTab.click();
    const keptRow = window.getByRole("treeitem", { name: "kept.txt", exact: true });
    const selectedRow = window.getByRole("treeitem", { name: "selected.ts", exact: true });
    await window.getByRole("treeitem", { name: "a-open", exact: true }).click();
    await expect(keptRow).toHaveCount(1);

    await changesTab.click();
    await window.getByRole("option", { name: "selected.ts" }).click();
    await expect(changesTab).toHaveAttribute("aria-selected", "true");

    await filesTab.click();
    await expect(selectedRow).toHaveAttribute("aria-selected", "true");
    await expect(selectedRow).toBeVisible();
    await expect(keptRow).toHaveCount(1);
    await expect
      .poll(() =>
        window.getByRole("tree", { name: "Files" }).evaluate((element) => element.scrollTop),
      )
      .toBeGreaterThan(0);
    await expect(selectedRow).toBeInViewport();

    await window.getByRole("treeitem", { name: "z-target", exact: true }).click();
    await expect(selectedRow).toHaveCount(0);
    await changesTab.click();
    await filesTab.click();
    await expect(selectedRow).toHaveCount(0);

    await window.keyboard.press("Meta+P");
    await window.getByPlaceholder("Search files by name").fill("other");
    await fileSearch(window).getByRole("option", { name: "other.ts" }).click();
    await expect(
      window.getByRole("treeitem", { name: "other.ts", exact: true, selected: true }),
    ).toBeVisible();
    await expect(keptRow).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Files が hidden の間に追加されたファイルを古い directory cache から reveal できる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "existing/old.txt": "old\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const filesTab = window.getByRole("tab", { name: "Files", exact: true });
    const changesTab = window.getByRole("tab", { name: "Changes", exact: true });
    await filesTab.click();
    const existingDirectory = window.getByRole("treeitem", { name: "existing", exact: true });
    const oldRow = window.getByRole("treeitem", { name: "old.txt", exact: true });
    await existingDirectory.click();
    await expect(oldRow).toHaveCount(1);
    await existingDirectory.click();
    await expect(oldRow).toHaveCount(0);

    await changesTab.click();
    await writeFiles(repoDir, {
      "existing/new-directory/new.ts": "export const addedWhileHidden = true;\n",
    });
    const changedFile = window.getByRole("option", { name: "new.ts" });
    await expect(changedFile).toBeVisible({ timeout: 10_000 });
    await changedFile.click();

    await filesTab.click();
    await expect(
      window.getByRole("treeitem", { name: "new.ts", exact: true, selected: true }),
    ).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Changes タブは staged と unstaged を別セクションで表示し、それぞれの diff と行数を出す", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# original\n",
      "src/app.ts": "export const value = 1;\n",
    });
    await writeFiles(repoDir, { "README.md": "# staged\n" });
    git(["add", "README.md"], repoDir);
    await writeFiles(repoDir, {
      "README.md": "# unstaged\n",
      "src/app.ts": "export const value = 2;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    // header: label + 合計行数 (file 数は Changes badge にだけ出す)
    const stagedSection = window.getByRole("group", { name: "Staged", exact: true });
    const unstagedSection = window.getByRole("group", { name: "Unstaged", exact: true });
    await expect(stagedSection.getByRole("heading", { name: "Staged" })).toHaveText("Staged+1-1", {
      timeout: 10_000,
    });
    await expect(unstagedSection.getByRole("heading", { name: "Unstaged" })).toHaveText(
      "Unstaged+2-2",
    );
    const stagedReadme = stagedSection.getByRole("option", { name: "README.md" });
    const unstagedReadme = unstagedSection.getByRole("option", { name: "README.md" });
    await expect(stagedReadme).toContainText("M");
    await expect(stagedReadme.getByText("+1-1", { exact: true })).toBeVisible();
    await expect(unstagedSection.getByRole("option", { name: "app.ts" })).toContainText("M");

    // Staged の行は HEAD ↔ index の diff を出す (差分のある Markdown は既定で閲覧モードになる)
    await stagedReadme.click();
    await expectPreviewPath(window, "README.md");
    await expect(window.getByRole("deletion")).toContainText("# original");
    await expect(window.getByRole("insertion")).toContainText("# staged");
    await expect(codePanel(window).getByText("+1-1", { exact: true })).toBeVisible();

    // Unstaged の行は index ↔ 作業ツリーの diff を出す
    await unstagedReadme.click();
    await expect(window.getByRole("deletion")).toContainText("# staged");
    await expect(window.getByRole("insertion")).toContainText("# unstaged");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Changes タブは変更が無いと No changes を表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    git(["update-ref", "refs/remotes/origin/main", "HEAD"], repoDir);
    git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], repoDir);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    await expect(
      visibleWorktreeView(window).getByText("No changes", { exact: true }),
    ).toBeVisible();
    // 0 件のときはカウントのバッジを出さない。
    await expect(
      window.getByRole("tab", { name: "Changes", exact: true, selected: true }),
    ).toHaveText("Changes");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("default branch が無ければ Committed に明示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    git(["switch", "-c", "feature"], repoDir);
    git(["branch", "-D", "main"], repoDir);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const committedSection = window.getByRole("group", { name: "Committed", exact: true });
    await expect(
      committedSection.getByText("Base branch is unknown.", { exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(window.getByRole("button", { name: "Reviewed", exact: true })).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("origin/main が local main より新しいときは origin/main を基準にして Committed を表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/app.ts": "export const value = 1;\n",
    });
    const taskWorktreePath = await createGitWorktree(context, repoDir, "feature-origin-base");
    await writeFiles(taskWorktreePath, {
      "src/upstream.ts": "export const upstream = true;\n",
    });
    git(["add", "src/upstream.ts"], taskWorktreePath);
    git(["commit", "-m", "upstream commit"], taskWorktreePath);
    git(["update-ref", "refs/remotes/origin/main", "HEAD"], taskWorktreePath);
    git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"], taskWorktreePath);

    await writeFiles(taskWorktreePath, {
      "src/app.ts": "export const value = 2;\n",
    });
    git(["add", "src/app.ts"], taskWorktreePath);
    git(["commit", "-m", "feature commit"], taskWorktreePath);

    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "feature-origin-base", worktrees: [{ worktreePath: taskWorktreePath }] },
    ]);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await selectTopicWorktree(window, "feature-origin-base", "feature-origin-base");

    const committedSection = window.getByRole("group", { name: "Committed", exact: true });
    const committedHeader = committedSection.getByRole("button", {
      name: /^Committed\s*origin\/main/,
    });
    await expect(committedHeader).toBeVisible({ timeout: 10_000 });
    await committedHeader.click();

    await expect(committedSection.getByRole("option")).toHaveCount(1);
    const committedRow = committedSection.getByRole("option", { name: "app.ts" });
    await committedRow.click();
    await expectPreviewPath(window, "src/app.ts");
    await expect(codePanel(window).getByText("from origin/main", { exact: true })).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("default branch が master でも Committed の Reviewed は commit 後と再起動後に残る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/app.ts": "export const value = 1;\n",
    });
    git(["branch", "-m", "master"], repoDir);
    git(["update-ref", "refs/remotes/origin/master", "HEAD"], repoDir);
    git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/master"], repoDir);
    const taskWorktreePath = await createGitWorktree(context, repoDir, "feature-review");
    await writeFiles(taskWorktreePath, {
      "src/app.ts": "export const value = 2;\n",
    });
    git(["add", "src/app.ts"], taskWorktreePath);
    git(["commit", "-m", "feature"], taskWorktreePath);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "feature-review", worktrees: [{ worktreePath: taskWorktreePath }] },
    ]);

    let launched = await launchWindow(context);
    app = launched.app;
    let window = launched.window;
    await selectTopicWorktree(window, "feature-review", "feature-review");

    let committedSection = window.getByRole("group", { name: "Committed", exact: true });
    let committedHeader = committedSection.getByRole("button", { name: /^Committed\s*master/ });
    await expect(committedHeader).toHaveAttribute("aria-expanded", "false", { timeout: 10_000 });
    await expect(committedSection.getByRole("option")).toHaveCount(0);

    await committedHeader.click();
    let committedRow = committedSection.getByRole("option", { name: "app.ts" });
    await committedRow.click();
    await expectPreviewPath(window, "src/app.ts");
    await expect(codePanel(window).getByText("from master", { exact: true })).toBeVisible();
    await expect(window.getByTitle("Committed diffs cannot be edited")).toBeDisabled();

    await window.getByRole("button", { name: "Reviewed", exact: true }).click();
    await expect(committedRow).toHaveAccessibleDescription("Reviewed");

    // file-reviews.json は metadata と分離され、worktree path ごとに保存される。
    const stored = JSON.parse(await readFile(`${context.yuruHome}/file-reviews.json`, "utf8")) as {
      worktrees: Record<string, Record<string, string>>;
    };
    expect(Object.keys(stored.worktrees[taskWorktreePath] ?? {})).toEqual(["src/app.ts"]);

    await closeYuru(app);
    app = null;
    launched = await launchWindow(context);
    app = launched.app;
    window = launched.window;
    await selectTopicWorktree(window, "feature-review", "feature-review");
    committedSection = window.getByRole("group", { name: "Committed", exact: true });
    committedHeader = committedSection.getByRole("button", { name: /^Committed\s*master/ });
    await committedHeader.click();
    committedRow = committedSection.getByRole("option", { name: "app.ts" });
    await expect(committedRow).toHaveAccessibleDescription("Reviewed");

    // 新しい worktree 内容は未レビューだが、承認済み HEAD の Committed 行は維持される。
    await writeFiles(taskWorktreePath, {
      "src/app.ts": "export const value = 3;\n",
    });
    const unstagedSection = window.getByRole("group", { name: "Unstaged", exact: true });
    const unstagedRow = unstagedSection.getByRole("option", { name: "app.ts" });
    await expect(unstagedRow).toBeVisible({ timeout: 7_000 });
    await expect(unstagedRow).not.toHaveAccessibleDescription("Reviewed");
    await expect(committedRow).toHaveAccessibleDescription("Reviewed");

    await unstagedRow.click();
    await expect(codePanel(window).getByText("from master", { exact: true })).toHaveCount(0);
    await expect(window.getByRole("button", { name: "Reviewed", exact: true })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await window.getByRole("button", { name: "Reviewed", exact: true }).click();
    await expect(unstagedRow).toHaveAccessibleDescription("Reviewed");

    git(["add", "src/app.ts"], taskWorktreePath);
    git(["commit", "-m", "feature v3"], taskWorktreePath);
    await expect(unstagedSection).toHaveCount(0, { timeout: 7_000 });
    await expect(committedRow).toHaveAccessibleDescription("Reviewed");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Changes タブは削除ファイルを D として表示し diff を開く", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "delete-me.txt": "deleted content\n",
    });
    await rm(`${repoDir}/delete-me.txt`);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const changeItem = window.getByRole("option", { name: "delete-me.txt" });
    await expect(changeItem).toContainText("D", { timeout: 10_000 });
    await expect(changeItem.getByText("-1", { exact: true })).toBeVisible();
    await changeItem.click();

    await expectPreviewPath(window, "delete-me.txt");
    await expect(window.getByRole("deletion")).toContainText("deleted content");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Yuru API の review mark / unmark で Changes の Reviewed 状態をまとめて更新できる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "src/app.ts": "export const value = 1;\n",
      "test/a.test.ts": "export const a = 1;\n",
      "test/b.test.ts": "export const b = 1;\n",
    });
    const taskWorktreePath = await createGitWorktree(context, repoDir, "feature-review-api");
    await writeFiles(taskWorktreePath, { "test/a.test.ts": "export const a = 2;\n" });
    git(["add", "test/a.test.ts"], taskWorktreePath);
    git(["commit", "-m", "update test a"], taskWorktreePath);
    await writeFiles(taskWorktreePath, { "test/b.test.ts": "export const b = 2;\n" });

    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "feature-review-api", worktrees: [{ worktreePath: taskWorktreePath }] },
    ]);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await selectTopicWorktree(window, "feature-review-api", "feature-review-api");

    const committedSection = window.getByRole("group", { name: "Committed", exact: true });
    await committedSection.getByRole("button", { name: /^Committed/ }).click();
    const committedRow = committedSection.getByRole("option", { name: "a.test.ts" });
    const unstagedRow = window
      .getByRole("group", { name: "Unstaged", exact: true })
      .getByRole("option", { name: "b.test.ts" });
    await expect(committedRow).toBeVisible();
    await expect(unstagedRow).toBeVisible();
    await expect(committedRow).not.toHaveAccessibleDescription("Reviewed");
    await expect(unstagedRow).not.toHaveAccessibleDescription("Reviewed");

    const runDir = path.join(context.yuruHome, "run");
    await expect
      .poll(async () => (await readdir(runDir)).filter((name) => name.endsWith(".sock")))
      .toHaveLength(1);
    const socketName = (await readdir(runDir)).find((name) => name.endsWith(".sock"));
    if (!socketName) {
      throw new Error("Yuru API socket was not found");
    }
    const cliPath = path.join(context.repoRoot, "scripts/yuru-cli/index.mjs");
    const cliEnv = {
      ...process.env,
      HOME: context.tmpHome,
      YURU_API_SOCKET: path.join(runDir, socketName),
      YURU_HOME: context.yuruHome,
    };

    const markResult = await execFileAsync(
      process.execPath,
      [cliPath, "review", "mark", "--worktree", taskWorktreePath, "test/a.test.ts", "test/b.test.ts"],
      { cwd: repoDir, env: cliEnv },
    );
    expect(markResult.stdout.trim()).toBe("Marked 2 files as reviewed");
    await expect(committedRow).toHaveAccessibleDescription("Reviewed");
    await expect(unstagedRow).toHaveAccessibleDescription("Reviewed");

    const unmarkResult = await execFileAsync(
      process.execPath,
      [cliPath, "review", "unmark", "--worktree", taskWorktreePath, "test/a.test.ts"],
      { cwd: repoDir, env: cliEnv },
    );
    expect(unmarkResult.stdout.trim()).toBe("Unmarked 1 file");
    await expect(committedRow).not.toHaveAccessibleDescription("Reviewed");
    await expect(unstagedRow).toHaveAccessibleDescription("Reviewed");

    await expect(
      execFileAsync(
        process.execPath,
        [cliPath, "review", "mark", "--worktree", taskWorktreePath, "src/app.ts"],
        { cwd: repoDir, env: cliEnv },
      ),
    ).rejects.toThrow(/has no reviewable changes/);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
