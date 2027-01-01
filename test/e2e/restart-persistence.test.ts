import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createFakeAgentBin, fakeAgentEnv } from "./fake-agents";
import {
  addBookmarkFromModal,
  bookmarksPane,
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
    await addBookmarkFromModal(window, "https://example.com/kept");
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
    await expect(bookmarksPane(window).getByLabel("1 bookmarks")).toHaveText("1");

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

test("アップデート再起動の記録があれば複数 topic の稼働中 session を自動で resume して先頭タブを開き、次の通常起動では再開しない", async () => {
  test.setTimeout(90_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "Topic A" },
      { repoId, name: "Topic B" },
    ]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const env = fakeAgentEnv(binDir);

    let launched = await launchWindow(context, { env });
    app = launched.app;
    let window = launched.window;

    await topicCard(window, "Topic B").click();
    await newSessionButton(window, "Codex").click();
    await expect(terminal(window)).toContainText("FAKE_CODEX started", { timeout: 10_000 });
    await terminal(window).click();
    await window.keyboard.type("say Background task");
    await window.keyboard.press("Enter");
    await expect(terminalRuntimeTabs(window)).toHaveText(["Background task"], { timeout: 10_000 });

    await topicCard(window, "Topic A").click();
    await newSessionButton(window, "Codex").click();
    await expect(terminal(window)).toContainText("FAKE_CODEX started", { timeout: 10_000 });
    await terminal(window).click();
    await window.keyboard.type("say Active work");
    await window.keyboard.press("Enter");
    await expect(terminalRuntimeTabs(window)).toHaveText(["Active work"], { timeout: 10_000 });

    await terminalHomeTab(window).click();
    await newSessionButton(window, "Codex").click();
    await expect(terminal(window)).toContainText("FAKE_CODEX started", { timeout: 10_000 });
    await terminal(window).click();
    await window.keyboard.type("say Stopped work");
    await window.keyboard.press("Enter");
    await expect(terminalRuntimeTabs(window)).toHaveText(["Active work", "Stopped work"], {
      timeout: 10_000,
    });

    await expect
      .poll(async () => {
        const stored = await readTopics(context);
        const a = stored.topics.find((topic) => topic.name === "Topic A");
        const b = stored.topics.find((topic) => topic.name === "Topic B");
        return (
          a?.sessions.length === 2 &&
          a.sessions.every((session) => session.agentSessionId !== null) &&
          b?.sessions.length === 1 &&
          b.sessions.every((session) => session.agentSessionId !== null)
        );
      })
      .toBe(true);

    const stored = await readTopics(context);
    const topicA = stored.topics.find((topic) => topic.name === "Topic A")!;
    const topicB = stored.topics.find((topic) => topic.name === "Topic B")!;
    const restartResumePath = path.join(context.yuruHome, "restart-resume-sessions.json");
    await writeFile(
      restartResumePath,
      JSON.stringify({
        savedAt: Date.now(),
        sessions: [
          { topicId: topicA.id, sessionId: topicA.sessions[0].sessionId },
          { topicId: topicB.id, sessionId: topicB.sessions[0].sessionId },
        ],
      }),
    );

    await closeYuru(app);
    app = null;

    launched = await launchWindow(context, { env });
    app = launched.app;
    window = launched.window;

    await expect(topicCard(window, "Topic A")).toHaveAttribute("aria-selected", "true");
    await expect(terminalRuntimeTabs(window)).toHaveText(["Active work"], { timeout: 10_000 });
    await expect(terminalRuntimeTabs(window).first()).toHaveAttribute("aria-selected", "true");
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "false");
    await expect(terminal(window)).toContainText("FAKE_CODEX resumed", { timeout: 10_000 });
    await expect(
      topicCard(window, "Topic B").getByLabel("Codex session active"),
    ).toBeVisible({ timeout: 10_000 });
    expect(existsSync(restartResumePath)).toBe(false);

    await terminalHomeTab(window).click();
    await expect(sessionRows(window)).toHaveText([/Active work.*active/, /Stopped work.*inactive/]);

    await topicCard(window, "Topic B").click();
    await expect(terminalRuntimeTabs(window)).toHaveText(["Background task"]);
    await expect(terminalRuntimeTabs(window).first()).toHaveAttribute("aria-selected", "true");
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "false");
    await expect(terminal(window)).toContainText("FAKE_CODEX resumed", { timeout: 10_000 });

    // 通常の終了→起動では自動 resume されない。
    await closeYuru(app);
    app = null;

    launched = await launchWindow(context, { env });
    app = launched.app;
    window = launched.window;

    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");
    await expect(
      topicCard(window, "Topic A").getByLabel("Codex session inactive"),
    ).toHaveCount(2);
    await expect(
      topicCard(window, "Topic B").getByLabel("Codex session inactive"),
    ).toBeVisible();
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
