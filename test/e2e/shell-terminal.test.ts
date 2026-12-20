import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  errorLog,
  errorsRow,
  launchWindow,
  mainCard,
  openMainTerminal,
  readTopics,
  registerRepo,
  sessionHome,
  terminalHomeTab,
  terminalRuntimeTabs,
  topicsPath,
  visibleWorktreeView,
  writeMetadata,
} from "./helpers";

test("main の素のターミナルを開いて入力と exit を扱い、Home から開き直せる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await openMainTerminal(window);
    const sessionView = visibleWorktreeView(window);
    await expect(terminalRuntimeTabs(window)).toHaveText(["Terminal"]);

    await sessionView.locator(".xterm").click();
    await window.keyboard.type("printf 'YURU_ECHO_OK\\n'");
    await window.keyboard.press("Enter");
    await expect(sessionView.locator(".xterm")).toContainText("YURU_ECHO_OK", {
      timeout: 10_000,
    });

    // ターミナルが終わるとタブが消え、Open Terminal を出す Home に戻る。
    await window.keyboard.type("exit");
    await window.keyboard.press("Enter");
    await expect(sessionHome(window).getByRole("button", { name: "Open Terminal" })).toBeVisible({
      timeout: 10_000,
    });
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(sessionView.locator(".xterm")).toHaveCount(0);

    // Open Terminal で開き直せ、続けて押すとタブが増える。
    await sessionHome(window).getByRole("button", { name: "Open Terminal" }).click();
    await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 10_000 });
    await terminalHomeTab(window).click();
    await sessionHome(window).getByRole("button", { name: "Open Terminal" }).click();
    await expect(terminalRuntimeTabs(window)).toHaveText(["Terminal", "Terminal"]);

    // × で閉じたタブの分だけ減り、全部閉じると Home に戻る。
    const killButtons = window.getByRole("main").getByRole("button", { name: "Kill runtime: Terminal" });
    await killButtons.first().click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(1);
    await killButtons.first().click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("repo の main を切り替えると、その repo の素のターミナルに切り替わる", async () => {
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
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await mainTerminalCardForRepo(window, firstRepo).click();
    const sessionView = visibleWorktreeView(window);
    await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 10_000 });
    await sessionView.locator(".xterm").click();
    await window.keyboard.type("printf 'FIRST_RUNTIME\\n'");
    await window.keyboard.press("Enter");
    await expect(sessionView.locator(".xterm")).toContainText("FIRST_RUNTIME", {
      timeout: 10_000,
    });

    await mainTerminalCardForRepo(window, secondRepo).click();
    await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 10_000 });
    // Wait until the second runtime has rendered its own shell prompt (which shows
    // that repo's directory) before typing. Otherwise the first terminal is still
    // mounted/focused during the switch and the keystrokes land in it.
    await expect(sessionView.locator(".xterm")).toContainText(path.basename(secondRepo), {
      timeout: 10_000,
    });
    await sessionView.locator(".xterm").click();
    await window.keyboard.type("printf 'SECOND_RUNTIME\\n'");
    await window.keyboard.press("Enter");
    await expect(sessionView.locator(".xterm")).toContainText("SECOND_RUNTIME", {
      timeout: 10_000,
    });

    await mainTerminalCardForRepo(window, firstRepo).click();
    await expect(sessionView.locator(".xterm")).toContainText("FIRST_RUNTIME", {
      timeout: 10_000,
    });
    // Run a fresh command on the re-selected runtime and wait for its echo. This
    // anchors the negative assertion below: by the time the new output appears,
    // any (buggy) leaked output from the other runtime would already have surfaced,
    // so checking absence here is not racing against late-arriving data.
    await sessionView.locator(".xterm").click();
    await window.keyboard.type("printf 'BACK_ON_FIRST\\n'");
    await window.keyboard.press("Enter");
    await expect(sessionView.locator(".xterm")).toContainText("BACK_ON_FIRST", {
      timeout: 10_000,
    });
    await expect(sessionView.locator(".xterm")).not.toContainText("SECOND_RUNTIME");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("main の素のターミナルから作った worktree はどの topic にも紐づかず、Errors に知らせる", async () => {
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
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    await mainTerminalCardForRepo(window, firstRepo).click();
    const sessionView = visibleWorktreeView(window);
    await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 10_000 });
    await sessionView.locator(".xterm").click();
    await window.keyboard.type('node "$YURU_CLI" worktree create current-repo-api');
    await window.keyboard.press("Enter");

    const currentWorktreePath = path.join(firstRepo, ".yuru", "worktrees", "current-repo-api");
    await expect(sessionView.locator(".xterm")).toContainText(
      `Created worktree ${currentWorktreePath}`,
      { timeout: 10_000 },
    );
    expect(existsSync(currentWorktreePath)).toBe(true);

    await sessionView.locator(".xterm").click();
    await window.keyboard.type(
      `node "$YURU_CLI" worktree create cross-repo-api --repo ${JSON.stringify(secondRepo)}`,
    );
    await window.keyboard.press("Enter");

    const crossRepoWorktreePath = path.join(secondRepo, ".yuru", "worktrees", "cross-repo-api");
    await expect(sessionView.locator(".xterm")).toContainText(
      `Created worktree ${crossRepoWorktreePath}`,
      { timeout: 10_000 },
    );
    expect(existsSync(crossRepoWorktreePath)).toBe(true);
    expect(existsSync(path.join(firstRepo, ".yuru", "worktrees", "cross-repo-api"))).toBe(false);

    // topic の外で作ったので、どの topic にも入らず、紐づかない worktree として知らせる。
    const topics = existsSync(topicsPath(context)) ? (await readTopics(context)).topics : [];
    expect(topics).toEqual([]);
    await expect(errorsRow(window).getByLabel(/ warnings$/)).toHaveText("2", { timeout: 15_000 });
    await errorsRow(window).click();
    await expect(errorLog(window)).toContainText(
      'Worktree "current-repo-api" is not linked to any topic.',
    );
    await expect(errorLog(window)).toContainText(
      'Worktree "cross-repo-api" is not linked to any topic.',
    );
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

function mainTerminalCardForRepo(window: Page, repoPath: string): Locator {
  return mainCard(window, repoPath);
}
