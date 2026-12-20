import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import path from "node:path";
import { createFakeAgentBin, fakeAgentEnv } from "./fake-agents";
import {
  bookmarksButton,
  bookmarksPopover,
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createGitWorktree,
  launchWindow,
  newSessionButton,
  readTopics,
  registerRepo,
  seedTopics,
  sessionButton,
  sessionRows,
  sidebar,
  terminalHomeTab,
  terminalRuntimeTabs,
  topicCard,
  visibleWorktreeView,
  worktreeList,
  worktreeRow,
} from "./helpers";

function terminal(window: Page): Locator {
  return visibleWorktreeView(window).locator(".xterm");
}

test("再起動しても topic・session・worktree・選択・ブックマークが戻り、session は止まった状態から resume できる", async () => {
  test.setTimeout(90_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const worktreePath = await createGitWorktree(context, repoDir, "kept-worktree");
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "Other" },
      { repoId, name: "Persisted", worktrees: [{ worktreePath, createdByTopic: true }] },
    ]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const env = fakeAgentEnv(binDir);

    let launched = await launchWindow(context, { env });
    app = launched.app;
    let window = launched.window;
    await topicCard(window, "Persisted").click();
    await worktreeRow(window, "kept-worktree").click();
    await newSessionButton(window, "Codex").click();
    await expect(terminal(window)).toContainText("FAKE_CODEX started", { timeout: 10_000 });
    await terminal(window).click();
    await window.keyboard.type("say Remember me");
    await window.keyboard.press("Enter");
    await expect(terminalRuntimeTabs(window)).toHaveText(["Remember me"], { timeout: 10_000 });
    await bookmarksButton(window).click();
    const input = bookmarksPopover(window).getByPlaceholder("URL または /tmp/file.md を追加...");
    await input.fill("https://example.com/kept");
    await input.press("Enter");
    await window.keyboard.press("Escape");
    await expect
      .poll(async () =>
        (await readTopics(context)).topics
          .find((topic) => topic.name === "Persisted")
          ?.sessions.map((session) => session.agentSessionId !== null),
      )
      .toEqual([true]);
    await closeYuru(app);
    app = null;

    launched = await launchWindow(context, { env });
    app = launched.app;
    window = launched.window;

    // 選んでいた topic と worktree が戻る。
    await expect(topicCard(window, "Persisted")).toHaveAttribute("aria-selected", "true");
    await expect(worktreeList(window).getByRole("option")).toHaveText(["main", "kept-worktree"]);
    await expect(worktreeRow(window, "kept-worktree")).toHaveAttribute("aria-selected", "true");
    await expect(bookmarksButton(window).getByLabel(/ bookmarks$/)).toHaveText("1");

    // session は自動では動き出さず、止まった状態で Home とカードに残る。
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");
    await expect(sessionRows(window)).toHaveText([/Remember me.*inactive/]);
    await expect(
      topicCard(window, "Persisted").getByLabel("Codex session inactive"),
    ).toBeVisible();

    await sessionButton(window, /Remember me/).click();
    await expect(terminal(window)).toContainText("FAKE_CODEX resumed", { timeout: 10_000 });

    // v1 にあった origin からの作成・Suggested・非表示・Pinned はない。
    await expect(sidebar(window)).not.toContainText(/Suggested|Pinned|from origin/i);
    await expect(window.getByRole("button", { name: /^Hide/ })).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topics.json の worktree がディスクから消えていたら、一覧から外して残りを出す", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const liveWorktree = await createGitWorktree(context, repoDir, "live-worktree");
    const staleWorktree = path.join(repoDir, ".yuru", "worktrees", "missing-worktree");
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      {
        repoId,
        name: "Stale",
        worktrees: [
          { worktreePath: liveWorktree, createdByTopic: true },
          { worktreePath: staleWorktree, createdByTopic: true },
        ],
      },
    ]);

    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await topicCard(window, "Stale").click();
    await expect(worktreeList(window).getByRole("option")).toHaveText(["main", "live-worktree"]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
