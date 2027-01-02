import { expect, test, type ElectronApplication } from "playwright/test";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createFakeAgentBin, fakeAgentEnv, readFakeAgentLaunches } from "./fake-agents";
import {
  addBookmarkFromModal,
  bookmarksPane,
  closeTopicDialog,
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  createTopic,
  createTopicDialog,
  errorsRow,
  gitOutput,
  launchWindow,
  newSessionButton,
  openTopicMenuItem,
  readTopics,
  registerRepo,
  renameTopicDialog,
  repoGroup,
  seedTopics,
  sessionHome,
  sidebar,
  terminalRuntimeTabs,
  topicCard,
  worktreeList,
  worktreeRow,
  writeMetadata,
  type E2eContext,
} from "./helpers";

function listedWorktrees(repoDir: string): string[] {
  return gitOutput(["worktree", "list", "--porcelain"], repoDir)
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function launch(context: E2eContext, env?: NodeJS.ProcessEnv) {
  return launchWindow(context, env ? { env } : {});
}

test("+ で開く Create Topic で topic を作ると repo に加わって選ばれ、worktree が main だけの空の topic になる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;

    await repoGroup(window, repoDir).getByRole("button", { name: "New topic" }).click();
    const dialog = createTopicDialog(window);
    const input = dialog.getByRole("textbox", { name: "Topic name" });
    await expect(input).toBeFocused();
    await input.fill("Fix CI");
    await input.press("Enter");

    await expect(dialog).toHaveCount(0);
    const card = topicCard(window, "Fix CI");
    await expect(card).toHaveAttribute("aria-selected", "true");
    await expect(card).toContainText("no session");
    await expect(worktreeList(window).getByRole("option")).toHaveText(["main"]);
    await expect(worktreeRow(window, "main")).toHaveAttribute("aria-selected", "true");
    await expect(sessionHome(window).getByRole("heading")).toHaveText(["New session", "Terminal"]);
    await expect.poll(async () => (await readTopics(context)).topics).toEqual([
      expect.objectContaining({ name: "Fix CI", sessions: [], worktrees: [] }),
    ]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Create Topic は空白だけの名前では作れず、Cancel・Esc・背景で閉じると何も作らない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;
    const newTopic = repoGroup(window, repoDir).getByRole("button", { name: "New topic" });
    const dialog = createTopicDialog(window);

    await newTopic.click();
    await dialog.getByRole("textbox", { name: "Topic name" }).fill("   ");
    await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
    await dialog.getByRole("textbox", { name: "Topic name" }).press("Enter");
    await expect(dialog).toBeVisible();

    await dialog.getByRole("textbox", { name: "Topic name" }).fill("cancelled");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);

    await newTopic.click();
    await dialog.getByRole("textbox", { name: "Topic name" }).fill("escaped");
    await window.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await newTopic.click();
    await dialog.getByRole("textbox", { name: "Topic name" }).fill("backdrop");
    await window.mouse.click(5, 5);
    await expect(dialog).toHaveCount(0);

    await expect(sidebar(window).getByRole("option")).toHaveCount(0);
    expect(existsSync(path.join(context.yuruHome, "topics.json"))).toBe(false);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Rename topic… は今の名前を選んだ状態で開き、保存するとカードと見出しに反映され、空白とキャンセルでは変わらない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "Old name" }]);
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Old name").click();

    await openTopicMenuItem(window, "Old name", "Rename topic…");
    const dialog = renameTopicDialog(window);
    const input = dialog.getByRole("textbox", { name: "Topic name" });
    await expect(input).toHaveValue("Old name");
    expect(
      await input.evaluate((element: HTMLInputElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    ).toEqual([0, "Old name".length]);

    await input.fill("  ");
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(topicCard(window, "Old name")).toBeVisible();

    await openTopicMenuItem(window, "Old name", "Rename topic…");
    await input.fill("New name");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(topicCard(window, "New name")).toBeVisible();
    await expect(topicCard(window, "Old name")).toHaveCount(0);

    await openTopicMenuItem(window, "New name", "Close topic…");
    await expect(closeTopicDialog(window)).toHaveAccessibleName('Close "New name"');
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("repo ごとに別々の topic を作れる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const firstRepo = await createCommittedRepo(context);
    const secondRepo = await createCommittedRepo(context);
    await writeMetadata(context, {
      repos: [
        { id: "repo-1", repoPath: firstRepo },
        { id: "repo-2", repoPath: secondRepo },
      ],
    });
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;

    await createTopic(window, repoGroup(window, firstRepo), "first-repo topic");
    await createTopic(window, repoGroup(window, secondRepo), "second-repo topic");

    await expect(repoGroup(window, firstRepo).getByRole("option")).toHaveText([
      /^first-repo topic/,
    ]);
    await expect(repoGroup(window, secondRepo).getByRole("option")).toHaveText([
      /^second-repo topic/,
    ]);
    await expect(topicCard(window, "second-repo topic")).toHaveAttribute("aria-selected", "true");
    await expect
      .poll(async () =>
        (await readTopics(context)).topics.map((topic) => [topic.repoId, topic.name]),
      )
      .toEqual([
        // 新しい topic は末尾に入る。並びは repo ごとにしか意味を持たない。
        ["repo-1", "first-repo topic"],
        ["repo-2", "second-repo topic"],
      ]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("Close topic… は topic が作った worktree だけを並べ、閉じると未コミットの変更ごと消して、外の worktree と main は残す", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    const created = await createGitWorktree(context, repoDir, "created-by-topic");
    const dirty = await createGitWorktree(context, repoDir, "dirty-by-topic");
    const external = await createGitWorktree(context, repoDir, "external-linked");
    const shared = await createGitWorktree(context, repoDir, "shared-with-other");
    await writeFile(path.join(dirty, "wip.txt"), "uncommitted\n");
    const [closingId, otherId] = await seedTopics(
      context,
      [
        {
          repoId,
          name: "Closing",
          worktrees: [
            { worktreePath: created, createdByTopic: true },
            { worktreePath: dirty, createdByTopic: true },
            { worktreePath: external, createdByTopic: false },
            { worktreePath: shared, createdByTopic: true },
          ],
        },
        { repoId, name: "Other", worktrees: [{ worktreePath: shared }] },
      ],
    );
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Closing").click();

    await openTopicMenuItem(window, "Closing", "Close topic…");
    const dialog = closeTopicDialog(window);
    const targets = dialog.getByRole("list", { name: "Worktrees to remove" }).getByRole("listitem");
    await expect(targets).toHaveText([
      /^created-by-topic/,
      /^dirty-by-topic.*Uncommitted changes/,
    ]);
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await expect(dialog.getByRole("alert")).toHaveText(
      "One or more worktrees have uncommitted changes.",
    );

    // キャンセルすると何も消えない。
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(topicCard(window, "Closing")).toBeVisible();
    expect(listedWorktrees(repoDir)).toHaveLength(5);

    await openTopicMenuItem(window, "Closing", "Close topic…");
    await dialog.getByRole("button", { name: "Close and remove 2 worktrees" }).click();

    await expect(topicCard(window, "Closing")).toHaveCount(0);
    // 選んでいた topic を閉じても、同じ repo の topic へは移らず未選択になる。
    await expect(topicCard(window, "Other")).toHaveAttribute("aria-selected", "false");
    await expect(window.getByRole("main")).toContainText("Select a topic");
    // git worktree list の main 以外の並びは決まっていないので、順序を問わずに比べる。
    await expect
      .poll(() => listedWorktrees(repoDir).sort())
      .toEqual([repoDir, external, shared].sort());
    const stored = await readTopics(context);
    expect(stored.topics.map((topic) => topic.id)).toEqual([otherId]);
    expect(stored.topics.some((topic) => topic.id === closingId)).toBe(false);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("作った worktree が無い topic は削除の一覧なしで閉じられ、選んでいない topic を閉じても画面は変わらない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "Working" },
      { repoId, name: "Idle" },
    ]);
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Working").click();
    await expect(topicCard(window, "Working")).toHaveAttribute("aria-selected", "true");

    await openTopicMenuItem(window, "Idle", "Close topic…");
    const dialog = closeTopicDialog(window);
    await expect(dialog.getByRole("list", { name: "Worktrees to remove" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();

    await expect(topicCard(window, "Idle")).toHaveCount(0);
    await expect(topicCard(window, "Working")).toHaveAttribute("aria-selected", "true");
    await expect(sessionHome(window)).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic を閉じると session の runtime を止め、ブックマークを消すが、agent の会話履歴は残す", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    const [topicId] = await seedTopics(context, [
      { repoId, name: "Running" },
      { repoId, name: "Other" },
    ]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launch(context, fakeAgentEnv(binDir));
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Running").click();
    await newSessionButton(window, "Codex").click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(1);
    await expect.poll(async () => (await readFakeAgentLaunches(context.tmpHome)).length).toBe(1);
    const [started] = await readFakeAgentLaunches(context.tmpHome);
    await expect
      .poll(async () => (await readTopics(context)).topics[0]?.sessions[0]?.agentSessionId)
      .toBe(started.sessionId);

    await addBookmarkFromModal(window, "https://example.com/closing");
    await expect(
      bookmarksPane(window).getByRole("list", { name: "Bookmarks" }).getByRole("listitem"),
    ).toHaveCount(1);
    const bookmarksPath = path.join(context.yuruHome, "topic-bookmarks.json");
    await expect.poll(async () => (await readFile(bookmarksPath, "utf8")).includes(topicId)).toBe(true);

    await openTopicMenuItem(window, "Running", "Close topic…");
    await closeTopicDialog(window).getByRole("button", { name: "Close", exact: true }).click();
    await expect(topicCard(window, "Running")).toHaveCount(0);

    await expect.poll(() => isRunning(started.pid)).toBe(false);
    // 選んでいた topic が無くなっても、他の topic へは移らず未選択になる。
    await expect(topicCard(window, "Other")).toHaveAttribute("aria-selected", "false");
    await expect(window.getByRole("main")).toContainText("Select a topic");
    await expect.poll(async () => (await readTopics(context)).selection).toBeNull();
    await expect.poll(async () => (await readFile(bookmarksPath, "utf8")).includes(topicId)).toBe(false);
    // codex の会話ログは消さない。
    const sessionsDir = path.join(context.tmpHome, ".codex", "sessions");
    expect(existsSync(sessionsDir)).toBe(true);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic を切り替えると、その topic の repo のルートの Explorer になる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const firstRepo = await createCommittedRepo(context, { "first.txt": "first\n" });
    const secondRepo = await createCommittedRepo(context, { "second.txt": "second\n" });
    await writeMetadata(context, {
      repos: [
        { id: "repo-1", repoPath: firstRepo },
        { id: "repo-2", repoPath: secondRepo },
      ],
    });
    await seedTopics(context, [
      { repoId: "repo-1", name: "First" },
      { repoId: "repo-2", name: "Second" },
    ]);
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;

    await topicCard(window, "First").click();
    await expect(
      window.getByRole("region", { name: "Explorer" }).getByRole("tab"),
    ).toHaveText(["Changes", "Files", "Search"]);
    await window.getByRole("region", { name: "Explorer" }).getByRole("tab", { name: "Files" }).click();
    await window.getByRole("treeitem", { name: "first.txt", exact: true }).click();
    await expect(
      window.getByRole("region", { name: "Code panel" }).getByLabel("Worktree: main"),
    ).toHaveText("main");

    await topicCard(window, "Second").click();
    await expect(topicCard(window, "First")).toHaveAttribute("aria-selected", "false");
    await window.getByRole("region", { name: "Explorer" }).getByRole("tab", { name: "Files" }).click();
    await expect(window.getByRole("treeitem", { name: "second.txt", exact: true })).toBeVisible();
    await expect(window.getByRole("treeitem", { name: "first.txt", exact: true })).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("main カードを選んだ旧形式の選択が残っていても、未選択で起動する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "Topic" }], { kind: "main", repoId });
    const launched = await launch(context);
    app = launched.app;
    const window = launched.window;

    await expect(topicCard(window, "Topic")).toHaveAttribute("aria-selected", "false");
    await expect(window.getByRole("main")).toContainText("Select a topic");
    await expect(errorsRow(window).getByLabel(/ errors?$/)).toHaveCount(0);

    await topicCard(window, "Topic").click();
    await expect(sessionHome(window)).toBeVisible();
    await expect.poll(async () => (await readTopics(context)).selection).toMatchObject({
      kind: "topic",
    });
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
