import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  closeTopicDialog,
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  createTopic,
  errorsRow,
  homeSection,
  launchWindow,
  openTerminalButton,
  openTerminalFromHome,
  openTopicMenuItem,
  readTopics,
  registerRepo,
  repoGroup,
  seedTopics,
  sessionHome,
  terminalHomeTab,
  terminalRuntimeTabs,
  topicCard,
  visibleWorktreeView,
  worktreeList,
  writeMetadata,
} from "./helpers";

async function runInTerminal(window: Page, command: string): Promise<void> {
  await visibleWorktreeView(window).locator(".xterm").click();
  await window.keyboard.type(command);
  await window.keyboard.press("Enter");
}

test("topic の Home から素のターミナルを開いて入力と exit を扱い、番号は閉じても戻らない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "Shell" }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    const terminal = visibleWorktreeView(window).locator(".xterm");
    const card = topicCard(window, "Shell");

    // topic を開いただけではターミナルを起動しない。
    await card.click();
    await expect(openTerminalButton(window)).toBeVisible();
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(card).toContainText("no session");

    await openTerminalFromHome(window);
    await expect(terminalRuntimeTabs(window)).toHaveText(["Terminal 1"]);
    await expect(terminalRuntimeTabs(window)).toHaveAttribute("aria-selected", "true");
    await expect(window.getByRole("main").getByRole("button", { name: "Open on mobile" })).toBeVisible();
    await expect(card.getByText("terminal only", { exact: true })).toBeVisible();
    await runInTerminal(window, "printf 'YURU_ECHO_%s\\n' OK");
    await expect(terminal).toContainText("YURU_ECHO_OK", { timeout: 10_000 });

    await terminalHomeTab(window).click();
    await expect(homeSection(window, "Sessions")).toHaveCount(0);
    await openTerminalFromHome(window);
    await expect(terminalRuntimeTabs(window)).toHaveText(["Terminal 1", "Terminal 2"]);
    await expect(terminalRuntimeTabs(window).last()).toHaveAttribute("aria-selected", "true");
    await expect(card.getByText("2 terminals only", { exact: true })).toBeVisible();

    // 表示中のターミナルが終わると、他のタブが残っていても Home に戻る。
    await runInTerminal(window, "exit");
    await expect(terminalRuntimeTabs(window)).toHaveText(["Terminal 1"], { timeout: 10_000 });
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");

    await window.getByRole("main").getByRole("button", { name: "Kill runtime: Terminal 1" }).click();
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(card).toContainText("no session");

    await openTerminalFromHome(window);
    await expect(terminalRuntimeTabs(window)).toHaveText(["Terminal 3"]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic を切り替えると、その topic の素のターミナルに切り替わる", async () => {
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

    await createTopic(window, repoGroup(window, firstRepo), "First");
    await openTerminalFromHome(window);
    const sessionView = visibleWorktreeView(window);
    await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 10_000 });
    await sessionView.locator(".xterm").click();
    await window.keyboard.type("printf 'FIRST_RUNTIME\\n'");
    await window.keyboard.press("Enter");
    await expect(sessionView.locator(".xterm")).toContainText("FIRST_RUNTIME", {
      timeout: 10_000,
    });

    await createTopic(window, repoGroup(window, secondRepo), "Second");
    await openTerminalFromHome(window);
    await expect(sessionView.locator(".xterm")).toBeVisible({ timeout: 10_000 });
    // 入力する前に 2 つ目のランタイム自身のシェルプロンプト（その repo のディレクトリ名が出る）が
    // 描画されるのを待つ。待たないと切り替え途中で 1 つ目の端末がまだフォーカスを持っており、
    // キー入力がそちらに飛んでしまう。
    await expect(sessionView.locator(".xterm")).toContainText(path.basename(secondRepo), {
      timeout: 10_000,
    });
    await sessionView.locator(".xterm").click();
    await window.keyboard.type("printf 'SECOND_RUNTIME\\n'");
    await window.keyboard.press("Enter");
    await expect(sessionView.locator(".xterm")).toContainText("SECOND_RUNTIME", {
      timeout: 10_000,
    });

    await topicCard(window, "First").click();
    await expect(sessionView.locator(".xterm")).toContainText("FIRST_RUNTIME", {
      timeout: 10_000,
    });
    // 再選択したランタイムで新しいコマンドを実行し、その出力を待つ。これが下の不在検証の基準点になり、
    // 新出力が出るころには他ランタイムからの漏洩出力があれば既に届いているため、
    // 遅延データとの競合にならず不在を確認できる。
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

test("素のターミナルは topic の repo のルートで動き、作った worktree はその topic に紐づく", async () => {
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
    const [topicId] = await seedTopics(context, [{ repoId: "repo-1", name: "Shell" }]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    const terminal = visibleWorktreeView(window).locator(".xterm");
    await topicCard(window, "Shell").click();
    await openTerminalFromHome(window);

    const envPath = path.join(context.tmpHome, "terminal-env");
    await runInTerminal(
      window,
      `printf '%s\\n' "$PWD" "$YURU_TOPIC_ID" "$YURU_REPO_PATH" > ${JSON.stringify(envPath)}; printf 'ENV_%s\\n' DONE`,
    );
    await expect(terminal).toContainText("ENV_DONE", { timeout: 10_000 });
    expect((await readFile(envPath, "utf8")).trim().split("\n")).toEqual([
      firstRepo,
      topicId,
      firstRepo,
    ]);

    await runInTerminal(
      window,
      `git worktree add -q -b current-repo-wt .yuru/worktrees/current-repo-wt && printf 'WT1_%s\\n' DONE`,
    );
    await expect(terminal).toContainText("WT1_DONE", { timeout: 10_000 });

    const crossRepoWorktreePath = path.join(secondRepo, ".yuru", "worktrees", "cross-repo-wt");
    await runInTerminal(
      window,
      `git -C ${JSON.stringify(secondRepo)} worktree add -q -b cross-repo-wt ${JSON.stringify(crossRepoWorktreePath)} && printf 'WT2_%s\\n' DONE`,
    );
    await expect(terminal).toContainText("WT2_DONE", { timeout: 10_000 });
    expect(existsSync(crossRepoWorktreePath)).toBe(true);

    await expect(worktreeList(window).getByRole("option")).toHaveText(
      [/^main/, /^current-repo-wt/, new RegExp(`^${path.basename(secondRepo)}/cross-repo-wt`)],
      { timeout: 15_000 },
    );
    await expect
      .poll(async () => (await readTopics(context)).topics[0].worktrees)
      .toEqual([
        {
          worktreePath: path.join(firstRepo, ".yuru", "worktrees", "current-repo-wt"),
          createdByTopic: true,
        },
        { worktreePath: crossRepoWorktreePath, createdByTopic: true },
      ]);
    await expect(errorsRow(window).getByLabel(/ warnings$/)).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic を閉じると、その topic の素のターミナルだけを終わらせて未選択になる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [
      { repoId, name: "Closing" },
      { repoId, name: "Kept" },
    ]);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;

    const readShellPid = async (topicName: string): Promise<number> => {
      const pidPath = path.join(context.tmpHome, `${topicName}.pid`);
      await topicCard(window, topicName).click();
      await openTerminalFromHome(window);
      await runInTerminal(window, `echo $$ > ${JSON.stringify(pidPath)}; printf 'PID_%s\\n' DONE`);
      await expect(visibleWorktreeView(window).locator(".xterm")).toContainText("PID_DONE", {
        timeout: 10_000,
      });
      return Number((await readFile(pidPath, "utf8")).trim());
    };
    const keptPid = await readShellPid("Kept");
    const closingPid = await readShellPid("Closing");

    await openTopicMenuItem(window, "Closing", "Close topic…");
    await closeTopicDialog(window).getByRole("button", { name: "Close", exact: true }).click();
    await expect(topicCard(window, "Closing")).toHaveCount(0);
    await expect.poll(() => isRunning(closingPid)).toBe(false);
    expect(isRunning(keptPid)).toBe(true);
    await expect(topicCard(window, "Kept")).toHaveAttribute("aria-selected", "false");
    await expect(window.getByRole("main")).toContainText("Select a topic");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("素のターミナルはアプリを起動し直すと残らない", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "Shell" }]);
    const first = await launchWindow(context);
    app = first.app;
    await topicCard(first.window, "Shell").click();
    await openTerminalFromHome(first.window);
    await closeYuru(app);
    app = null;

    const second = await launchWindow(context);
    app = second.app;
    await expect(topicCard(second.window, "Shell")).toHaveAttribute("aria-selected", "true");
    await expect(topicCard(second.window, "Shell")).toContainText("no session");
    await expect(sessionHome(second.window)).toBeVisible();
    await expect(terminalRuntimeTabs(second.window)).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
