import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { buildWorktreeId } from "../../src/main/services/worktrees/worktree-identity";
import { createFakeAgentBin, fakeAgentEnv } from "./fake-agents";
import {
  addBookmarkFromModal,
  bookmarksPane,
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  errorLog,
  errorsRow,
  explorerPanel,
  git,
  launchWindow,
  newSessionButton,
  openedExternalUrls,
  pushLiveValue,
  readLiveValue,
  readTopics,
  recordLiveSubscriptions,
  registerRepo,
  removalDialog,
  removeButton,
  seedTopics,
  stubOpenExternal,
  terminalHomeTab,
  terminalRuntimeTabs,
  topicCard,
  visibleWorktreeView,
  worktreeList,
  worktreeRow,
  writeMetadata,
} from "./helpers";

function terminal(window: Page): Locator {
  return visibleWorktreeView(window).locator(".xterm");
}

async function typeLine(window: Page, line: string): Promise<void> {
  await terminal(window).click();
  await window.keyboard.type(line);
  await window.keyboard.press("Enter");
}

async function startSession(window: Page, provider: "Codex" | "Claude"): Promise<void> {
  const before = await terminalRuntimeTabs(window).count();
  if (before > 0) {
    await terminalHomeTab(window).click();
  }
  await newSessionButton(window, provider).click();
  await expect(terminalRuntimeTabs(window)).toHaveCount(before + 1);
  await expect(terminal(window)).toContainText(`FAKE_${provider.toUpperCase()} started`, {
    timeout: 10_000,
  });
}

function worktreeCount(window: Page): Locator {
  return worktreeList(window)
    .locator("xpath=..")
    .getByLabel(/^\d+ worktrees$/);
}

async function openFile(window: Page, name: string): Promise<void> {
  await explorerPanel(window).getByRole("tab", { name: "Files", exact: true }).click();
  await explorerPanel(window).getByRole("treeitem", { name, exact: true }).click();
}

function worktreeBadge(window: Page): Locator {
  return codePanel(window).getByLabel(/^Worktree: /);
}

async function removeWorktreeFromRow(window: Page, label: string): Promise<void> {
  const row = worktreeRow(window, label);
  await row.hover();
  await row.getByRole("button", { name: "More actions" }).click();
  await window.getByRole("menuitem", { name: "Remove worktree…" }).click();
  await expect(removalDialog(window)).toBeVisible();
  await removeButton(window).click();
  await expect(removalDialog(window)).toHaveCount(0);
}

test("topic の session が作った worktree は、続けて作っても別の session や別の repo でも、その topic に紐づく", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const otherRepo = await createCommittedRepo(context);
    await writeMetadata(context, {
      repos: [
        { id: "repo-1", repoPath: repoDir },
        { id: "repo-2", repoPath: otherRepo },
      ],
    });
    await seedTopics(context, [{ repoId: "repo-1", name: "Linking" }]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Linking").click();
    await expect(worktreeList(window).getByRole("option")).toHaveText(["main"]);

    await startSession(window, "Codex");
    await typeLine(window, "git worktree add -q -b burst-a .yuru/worktrees/burst-a");
    await typeLine(window, "git worktree add -q -b burst-b .yuru/worktrees/burst-b");
    await typeLine(window, "git worktree add -q -b burst-c .yuru/worktrees/burst-c");
    await expect(worktreeList(window).getByRole("option")).toHaveText(
      ["main", "burst-a", "burst-b", "burst-c"],
      { timeout: 15_000 },
    );

    // 同じ topic の 2 つ目の session (別の provider) が作った worktree も紐づく。
    await startSession(window, "Claude");
    await typeLine(window, "git worktree add -q -b from-claude .yuru/worktrees/from-claude");
    // 別の登録済み repo に作った worktree は {repo}/{worktree} で出る。
    const crossRepoWorktree = path.join(otherRepo, ".yuru", "worktrees", "cross-repo");
    await typeLine(window, `git -C ${otherRepo} worktree add -q -b cross-repo ${crossRepoWorktree}`);
    await expect(worktreeList(window).getByRole("option")).toHaveText(
      [
        "main",
        "burst-a",
        "burst-b",
        "burst-c",
        "from-claude",
        `${path.basename(otherRepo)}/cross-repo`,
      ],
      { timeout: 15_000 },
    );
    await expect(worktreeCount(window)).toHaveText("6");
    const stored = await readTopics(context);
    expect(stored.topics[0].worktrees.every((worktree) => worktree.createdByTopic)).toBe(true);
    // 紐づいた worktree は、どの topic にも紐づかない worktree として通知されない。
    await window.waitForTimeout(3_500);
    expect(await readLiveValue(window, "errors", [])).toEqual([]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic の session が yuru を通さず git で直接作った worktree も、その topic に紐づく", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "Direct" }]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Direct").click();
    await startSession(window, "Codex");

    // session は repo のルートで動く。session の cwd からの相対パスでも、-C で別の場所から repo
    // の外に作っても、作った worktree が紐づく。
    await typeLine(window, "git worktree add -q -b direct-a .yuru/worktrees/direct-a");
    const outside = path.join(context.tmpHome, "direct-b");
    await typeLine(window, `git -C ${repoDir} worktree add -q -b direct-b ${outside}`);
    await expect(worktreeList(window).getByRole("option")).toHaveText(
      ["main", "direct-a", "direct-b"],
      { timeout: 15_000 },
    );
    const stored = await readTopics(context);
    expect(stored.topics[0].worktrees.map((worktree) => worktree.createdByTopic)).toEqual([
      true,
      true,
    ]);
    // 紐づいた worktree は、どの topic にも紐づかない worktree として通知されない。
    await window.waitForTimeout(3_500);
    expect(await readLiveValue(window, "errors", [])).toEqual([]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("どの topic にも紐づかない worktree は、起動時からあっても後から増えても Errors に知らせる", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await createGitWorktree(context, repoDir, "orphan-at-start");
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await expect(errorsRow(window).getByLabel(/ warnings$/)).toHaveText("1", { timeout: 10_000 });
    await createGitWorktree(context, repoDir, "orphan-later");
    await expect(errorsRow(window).getByLabel(/ warnings$/)).toHaveText("2", { timeout: 15_000 });

    await errorsRow(window).click();
    await expect(errorLog(window)).toContainText(
      'Worktree "orphan-at-start" is not linked to any topic.',
    );
    await expect(errorLog(window)).toContainText(
      'Worktree "orphan-later" is not linked to any topic.',
    );
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("右ペインから worktree を消すと、選んでいた worktree なら main へ戻り、選んでいなければ選択と表示を保つ", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "shared.txt": "main\n" });
    const first = await createGitWorktree(context, repoDir, "first");
    const second = await createGitWorktree(context, repoDir, "second");
    await writeFile(path.join(first, "shared.txt"), "first\n");
    git(["commit", "-am", "first"], first);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      {
        repoId,
        name: "Removing",
        worktrees: [
          { worktreePath: first, createdByTopic: true },
          { worktreePath: second, createdByTopic: true },
        ],
      },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Removing").click();

    // main の行には削除のメニューを出さない。
    await expect(
      worktreeRow(window, "main").getByRole("button", { name: "More actions" }),
    ).toHaveCount(0);

    await worktreeRow(window, "first").click();
    await openFile(window, "shared.txt");
    await expect(worktreeBadge(window)).toHaveText("first");

    // 選んでいない worktree を消しても、選択と表示はそのまま。
    await removeWorktreeFromRow(window, "second");
    await expect(worktreeRow(window, "second")).toHaveCount(0);
    await expect(worktreeCount(window)).toHaveText("2");
    await expect(worktreeRow(window, "first")).toHaveAttribute("aria-selected", "true");
    await expect(worktreeBadge(window)).toHaveText("first");

    // 選んでいた worktree を消すと main へ戻り、main 側で開いているファイルが無ければコードパネルは閉じる。
    await removeWorktreeFromRow(window, "first");
    await expect(worktreeRow(window, "first")).toHaveCount(0);
    await expect(worktreeRow(window, "main")).toHaveAttribute("aria-selected", "true");
    await expect(codePanel(window)).toHaveCount(0);
    await expect(worktreeCount(window)).toHaveText("1");
    await expect.poll(async () => (await readTopics(context)).topics[0].worktrees).toEqual([]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("worktree の PR の状態を右ペインのバッジと topic カードの集計に出し、バッジを押すと開いてブックマークする", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "with-pr");
    const repoId = await registerRepo(context, repoDir);
    const [topicId] = await seedTopics(context, [
      { repoId, name: "PRs", worktrees: [{ worktreePath, createdByTopic: true }] },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await recordLiveSubscriptions(app, window);
    await stubOpenExternal(app);
    await topicCard(window, "PRs").click();
    await expect(worktreeRow(window, "with-pr")).toBeVisible();

    const worktreeId = buildWorktreeId(repoId, worktreePath);
    const url = "http://127.0.0.1:1/pull/74";
    const states = [
      [{ state: "open", isApproved: false }, "Open #74"],
      [{ state: "open", isApproved: true }, "Approved #74"],
      [{ state: "draft", isApproved: false }, "Draft #74"],
      [{ state: "merged", isApproved: false }, "Merged #74"],
      [{ state: "closed", isApproved: false }, "Closed #74"],
    ] as const;
    for (const [status, label] of states) {
      const badge = worktreeRow(window, "with-pr").getByRole("button", { name: label });
      await expect(async () => {
        await pushLiveValue(app!, "worktrees:pullRequest", [worktreeId], {
          kind: "pr",
          number: 74,
          url,
          ...status,
        });
        await expect(badge).toBeVisible({ timeout: 1000 });
      }).toPass();
    }

    await worktreeRow(window, "with-pr").getByRole("button", { name: "Closed #74" }).click();
    await expect.poll(() => openedExternalUrls(app!)).toEqual([url]);
    await expect(
      bookmarksPane(window).getByRole("list", { name: "Bookmarks" }).getByRole("listitem"),
    ).toHaveCount(1);

    // カードは状態ごとの件数を出し、0 件の状態は出さない。Approved は Open に含めて main が数える。
    const summary = topicCard(window, "PRs").getByRole("list", { name: "Pull requests" });
    await pushLiveValue(app, "topics:pullRequests", [topicId], {
      open: 2,
      draft: 1,
      merged: 1,
      closed: 0,
    });
    await expect(summary.getByRole("listitem")).toHaveText(["2", "1", "1"]);
    await expect(summary.getByLabel("Open 2")).toBeVisible();
    await expect(summary.getByLabel("Draft 1")).toBeVisible();
    await expect(summary.getByLabel("Merged 1")).toBeVisible();
    await expect(summary.getByLabel(/^Closed/)).toHaveCount(0);

    await pushLiveValue(app, "topics:pullRequests", [topicId], {
      open: 0,
      draft: 0,
      merged: 0,
      closed: 0,
    });
    await expect(summary).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("worktree を切り替えると Explorer とコードだけが変わり、session のタブとブックマークは変わらない", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, { "main-only.txt": "main\n" });
    const feature = await createGitWorktree(context, repoDir, "feature");
    await writeFile(path.join(feature, "feature-only.txt"), "feature\n");
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "Panes", worktrees: [{ worktreePath: feature, createdByTopic: true }] },
    ]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Panes").click();
    await startSession(window, "Codex");
    await startSession(window, "Codex");
    await addBookmarkFromModal(window, "https://example.com/shared");
    await expect(bookmarksPane(window).getByLabel("1 bookmarks")).toHaveText("1");

    // コードパネルを開いても閉じても、ターミナルの幅は変わらない。
    const terminalWidth = async () => (await terminal(window).boundingBox())!.width;
    const widthBefore = await terminalWidth();
    await openFile(window, "main-only.txt");
    await expect(worktreeBadge(window)).toHaveText("main");
    expect(await terminalWidth()).toBe(widthBefore);

    // session のタブを切り替えても、worktree と Explorer とコードはそのまま。
    const tabs = terminalRuntimeTabs(window);
    await tabs.first().click();
    await expect(worktreeRow(window, "main")).toHaveAttribute("aria-selected", "true");
    await expect(worktreeBadge(window)).toHaveText("main");

    // worktree を切り替えると Explorer とコードが変わり、タブとブックマークは変わらない。
    // worktree ごとに開いていたファイルを覚えるので、まだ何も開いていない feature では閉じる。
    await worktreeRow(window, "feature").click();
    await expect(
      explorerPanel(window).getByRole("treeitem", { name: "feature-only.txt" }),
    ).toBeVisible();
    await expect(codePanel(window)).toHaveCount(0);
    await expect(tabs).toHaveCount(2);
    await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
    await expect(bookmarksPane(window).getByLabel("1 bookmarks")).toHaveText("1");

    // feature で別のファイルを開き、main と行き来してもそれぞれのファイルに戻る。
    await openFile(window, "feature-only.txt");
    await expect(worktreeBadge(window)).toHaveText("feature");
    await expect(codePanel(window)).toContainText("feature");

    await worktreeRow(window, "main").click();
    await expect(worktreeBadge(window)).toHaveText("main");
    await expect(codePanel(window)).toContainText("main");

    await worktreeRow(window, "feature").click();
    await expect(worktreeBadge(window)).toHaveText("feature");
    await expect(codePanel(window)).toContainText("feature");

    await codePanel(window).getByRole("button", { name: "Close" }).click();
    await expect(codePanel(window)).toHaveCount(0);
    expect(await terminalWidth()).toBe(widthBefore);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic ごとに最後に選んだ worktree と session のタブを覚え、ブックマークは topic ごとに切り替わる", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const alpha = await createGitWorktree(context, repoDir, "alpha-wt");
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "Alpha", worktrees: [{ worktreePath: alpha, createdByTopic: true }] },
      { repoId, name: "Beta" },
    ]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    const window = launched.window;

    await topicCard(window, "Alpha").click();
    await worktreeRow(window, "alpha-wt").click();
    await startSession(window, "Codex");
    await startSession(window, "Codex");
    await terminalRuntimeTabs(window).first().click();
    await addBookmarkFromModal(window, "https://example.com/alpha");

    await topicCard(window, "Beta").click();
    await expect(worktreeList(window).getByRole("option")).toHaveText(["main"]);
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(bookmarksPane(window).getByLabel("0 bookmarks")).toHaveText("0");

    await topicCard(window, "Alpha").click();
    await expect(worktreeRow(window, "alpha-wt")).toHaveAttribute("aria-selected", "true");
    await expect(terminalRuntimeTabs(window)).toHaveCount(2);
    await expect(terminalRuntimeTabs(window).first()).toHaveAttribute("aria-selected", "true");
    await expect(bookmarksPane(window).getByLabel("1 bookmarks")).toHaveText("1");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("External のファイルを開いたまま worktree を切り替えても、外のファイルの表示は残る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  const outsideDir = await mkdtemp(path.join(tmpdir(), "yuru-e2e-external-"));
  try {
    const notePath = path.join(outsideDir, "external-notes.txt");
    await writeFile(notePath, "external content\n");
    const repoDir = await createCommittedRepo(context);
    const feature = await createGitWorktree(context, repoDir, "feature");
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "External", worktrees: [{ worktreePath: feature, createdByTopic: true }] },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "External").click();

    await addBookmarkFromModal(window, notePath);
    await bookmarksPane(window)
      .getByRole("listitem")
      .getByRole("button", { name: /external-notes\.txt/ })
      .click();
    await expect(worktreeBadge(window)).toHaveText("External");
    await expect(codePanel(window)).toContainText("external content");

    await worktreeRow(window, "feature").click();
    await expect(worktreeRow(window, "feature")).toHaveAttribute("aria-selected", "true");
    await expect(worktreeBadge(window)).toHaveText("External");
    await expect(codePanel(window)).toContainText("external content");

    // worktree のファイルを開いたときに、はじめてその worktree の表示に変わる。
    await openFile(window, "README.md");
    await expect(worktreeBadge(window)).toHaveText("feature");
  } finally {
    await closeYuru(app);
    await rm(outsideDir, { recursive: true, force: true });
    await context.cleanup();
  }
});
