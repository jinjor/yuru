import { expect, test, type ElectronApplication, type Page } from "playwright/test";
import { execFile } from "node:child_process";
import { readdir, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import path from "node:path";
import type { TopicSessions } from "../../src/shared/sessions";
import { createFakeAgentBin, fakeAgentEnv, readFakeAgentLaunches } from "./fake-agents";
import {
  closeYuru,
  codePanel,
  codeSearch,
  createCommittedRepo,
  createE2eContext,
  expectPreviewPath,
  explorerPanel,
  launchWindow,
  mainCard,
  newSessionButton,
  openMainTerminal,
  openTopicMenuItem,
  pushLiveValue,
  readLiveValue,
  recordLiveSubscriptions,
  registerRepo,
  seedTopics,
  sessionHome,
  terminalHomeTab,
  terminalRuntimeTabs,
  topicCard,
  visibleWorktreeView,
  closeTopicDialog,
  createTopicDialog,
  repoGroup,
} from "./helpers";

const execFileAsync = promisify(execFile);

test("topic の表示状態は切り替えても保たれ、hidden 中の更新と session の終了に追従する", async () => {
  test.setTimeout(120_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# keep alive e2e\n",
      "src/kept.ts": "export const value = 'before';\n",
    });
    const repoId = await registerRepo(context, repoDir);
    const [activeId, idleId] = await seedTopics(context, [
      { repoId, name: "Active" },
      { repoId, name: "Idle" },
    ]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    const window = launched.window;
    await recordLiveSubscriptions(app, window);
    const view = visibleWorktreeView(window);

    await topicCard(window, "Active").click();
    await newSessionButton(window, "Codex").click();
    await expect(view.locator(".xterm")).toContainText("FAKE_CODEX started", { timeout: 10_000 });
    await expect(topicCard(window, "Active").getByLabel("Codex session active · waiting")).toBeVisible({
      timeout: 10_000,
    });

    await view.getByRole("tab", { name: "Files", exact: true }).click();
    await view.getByRole("treeitem", { name: "src", exact: true }).click();
    await view.getByRole("treeitem", { name: "kept.ts", exact: true }).click();
    await expectPreviewPath(window, "src/kept.ts");

    await topicCard(window, "Idle").click();
    await expect(sessionHome(window)).toBeVisible();
    await expect(explorerPanel(window).getByText("No changes", { exact: true })).toBeVisible();
    // mount 直後の git state 取得が render count に混ざらないよう完了を待つ。
    await window.waitForTimeout(500);

    await resetRenderCounts(window, [activeId, idleId]);
    const marker = "HIDDEN_PUSH_REACHED_SIDEBAR";
    const topicSessions = await readLiveValue<TopicSessions>(window, "sessions:topicSessions", [
      activeId,
    ]);
    await pushLiveValue(app, "sessions:topicSessions", [activeId], {
      ...topicSessions,
      sessions: topicSessions.sessions.map((session) => ({ ...session, preview: marker })),
    });

    // 値は購読している Active のカードにだけ届く。TopicView は表示中の Idle も、
    // 購読が止まっている hidden の Active も再描画されない。
    await expect(topicCard(window, "Active")).toContainText(marker);
    expect(await readRenderCount(window, activeId)).toBe(0);
    expect(await readRenderCount(window, idleId)).toBe(0);

    await writeFile(path.join(repoDir, "src/kept.ts"), "export const value = 'changed while hidden';\n");
    await topicCard(window, "Active").click();

    // preview・Files タブ・展開したディレクトリは同じ instance の状態のまま残る。
    await expectPreviewPath(window, "src/kept.ts");
    await expect(view.getByRole("tab", { name: "Files", exact: true, selected: true })).toBeVisible();
    await expect(view.getByRole("treeitem", { name: "kept.ts", exact: true })).toBeVisible();

    // 戻ると購読し直して今の値が届き、hidden 中の変更へ 1 周期以内に追いつく。
    await view.getByRole("tab", { name: "Changes", exact: true }).click();
    const changedFile = view.getByRole("option", { name: "kept.ts" });
    await expect(changedFile).toBeVisible({ timeout: 4_000 });
    await changedFile.click();
    await expect(view.getByRole("insertion")).toContainText("changed while hidden");

    // hidden 中に session の runtime が止まっても instance は残る。ターミナルだけ Home に戻り、
    // Explorer の状態 (Changes タブ・開いていた diff) は残る。
    await topicCard(window, "Idle").click();
    const runtimeId = topicSessions.sessions[0].terminalRuntimeId;
    await window.evaluate((id) => window.yuru.invoke("terminalRuntimes:kill", id), runtimeId);
    await expect(topicCard(window, "Active").getByLabel("Codex session inactive")).toBeVisible();
    await topicCard(window, "Active").click();
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");
    await expect(terminalRuntimeTabs(window)).toHaveCount(0);
    await expect(view.getByRole("tab", { name: "Changes", exact: true, selected: true })).toBeVisible();
    await expect(view.getByRole("insertion")).toContainText("changed while hidden");

    // 閉じた topic と同じ名前で作り直しても、前の instance の状態は引き継がない。
    await openTopicMenuItem(window, "Active", "Close topic…");
    await closeTopicDialog(window).getByRole("button", { name: "Close", exact: true }).click();
    await expect(topicCard(window, "Active")).toHaveCount(0);
    await repoGroup(window, repoDir).getByRole("button", { name: "New topic" }).click();
    await createTopicDialog(window).getByRole("textbox", { name: "Topic name" }).fill("Active");
    await createTopicDialog(window).getByRole("button", { name: "Create" }).click();
    await expect(topicCard(window, "Active")).toHaveAttribute("aria-selected", "true");
    await expect(view.getByRole("tab", { name: "Changes", exact: true, selected: true })).toBeVisible();
    await expect(codePanel(window)).toHaveCount(0);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("同一 worktree 内で Files ⇄ Changes ⇄ Search を往復しても展開・検索語が残る", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "README.md": "# tab keep-alive e2e\n",
      "src/needle.ts": "export const YURU_TAB_KEEPALIVE_NEEDLE = true;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openMainTerminal(window);
    const sessionView = visibleWorktreeView(window);

    // Files: src を展開する
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("treeitem", { name: "src", exact: true }).click();
    await expect(
      sessionView.getByRole("treeitem", { name: "needle.ts", exact: true }),
    ).toBeVisible();

    // Changes を経由して Search を開き、検索語を入力する
    await sessionView.getByRole("tab", { name: "Changes", exact: true }).click();
    await sessionView.getByRole("tab", { name: "Search", exact: true }).click();
    await window.getByPlaceholder("Search code").fill("YURU_TAB_KEEPALIVE_NEEDLE");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toContainText(
      "1 matches",
      {
        timeout: 10_000,
      },
    );

    // Files に戻ると展開状態が残っている (unmount されていない)
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await expect(
      sessionView.getByRole("treeitem", { name: "needle.ts", exact: true }),
    ).toBeVisible();

    // Search に戻ると検索語・結果が残っている (再検索し直しにならない)
    await sessionView.getByRole("tab", { name: "Search", exact: true }).click();
    await expect(window.getByPlaceholder("Search code")).toHaveValue("YURU_TAB_KEEPALIVE_NEEDLE");
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toContainText(
      "1 matches",
    );

    // 検索結果は取得した時点のスナップショットとして扱う: 裏でマッチが増えるファイル変更が
    // あっても、query を打ち直さない限りタブに戻っただけでは再検索しない。
    // (再検索すれば "YURU_TAB_KEEPALIVE_NEEDLE" を含む行が2行になり 2 matches になるはず)
    await writeFile(
      path.join(repoDir, "src/needle.ts"),
      "export const YURU_TAB_KEEPALIVE_NEEDLE = true;\nexport const YURU_TAB_KEEPALIVE_NEEDLE_2 = true;\n",
    );
    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    await sessionView.getByRole("tab", { name: "Search", exact: true }).click();
    await expect(codeSearch(window).getByRole("status", { name: "Search status" })).toContainText(
      "1 matches",
    );
    await expect(codeSearch(window).getByRole("option")).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("訪問済みの topic に外から始めた session は、表示中のタブを変えずにタブへ加わる", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    const [topicId] = await seedTopics(context, [{ repoId, name: "External" }]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    const window = launched.window;
    const view = visibleWorktreeView(window);

    // session がない状態で一度訪問し、TopicView を keep-alive の対象にしてから main を開く。
    await topicCard(window, "External").click();
    await expect(sessionHome(window)).toBeVisible();
    await openMainTerminal(window);

    const runDir = path.join(context.yuruHome, "run");
    await expect
      .poll(async () => (await readdir(runDir)).filter((name) => name.endsWith(".sock")))
      .toHaveLength(1);
    const socketName = (await readdir(runDir)).find((name) => name.endsWith(".sock"));
    if (!socketName) {
      throw new Error("Yuru API socket was not found");
    }
    await execFileAsync(
      process.execPath,
      [
        path.join(context.repoRoot, "scripts/yuru-cli/index.mjs"),
        "session",
        "create",
        "--provider",
        "codex",
      ],
      {
        cwd: repoDir,
        env: {
          ...process.env,
          HOME: context.tmpHome,
          YURU_API_SOCKET: path.join(runDir, socketName),
          YURU_HOME: context.yuruHome,
          YURU_TOPIC_ID: topicId,
          YURU_REPO_PATH: repoDir,
        },
      },
    );
    await expect(topicCard(window, "External").getByLabel(/^Codex session active/)).toBeVisible({
      timeout: 15_000,
    });

    await topicCard(window, "External").click();
    await expect(terminalHomeTab(window)).toHaveAttribute("aria-selected", "true");
    await terminalRuntimeTabs(window).click();
    await expect(view.locator(".xterm")).toContainText("FAKE_CODEX started", { timeout: 15_000 });
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("topic と main を行き来しても、動いている PTY と表示中のバッファは作り直さない", async () => {
  test.setTimeout(60_000);
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    const repoId = await registerRepo(context, repoDir);
    await seedTopics(context, [{ repoId, name: "Running" }]);
    const binDir = await createFakeAgentBin(context.tmpHome);
    const launched = await launchWindow(context, { env: fakeAgentEnv(binDir) });
    app = launched.app;
    const window = launched.window;
    const terminal = visibleWorktreeView(window).locator(".xterm");

    await topicCard(window, "Running").click();
    await newSessionButton(window, "Codex").click();
    await expect(terminal).toContainText("FAKE_CODEX started", { timeout: 10_000 });
    // 送っていない入力は、動いている PTY の中にしかない。作り直した PTY では消える。
    await terminal.click();
    await window.keyboard.type("UNSENT_DRAFT_PROBE");
    await expect(terminal).toContainText("UNSENT_DRAFT_PROBE");

    await openMainTerminal(window);
    await terminal.click();
    await window.keyboard.type("printf 'MAIN_%s\\n' KEPT");
    await window.keyboard.press("Enter");
    await expect(terminal).toContainText("MAIN_KEPT", { timeout: 10_000 });

    await topicCard(window, "Running").click();
    await expect(terminal).toContainText("UNSENT_DRAFT_PROBE");
    expect(await readFakeAgentLaunches(context.tmpHome)).toHaveLength(1);

    await mainCard(window).click();
    await expect(terminal).toContainText("MAIN_KEPT");
    await expect(terminalRuntimeTabs(window)).toHaveCount(1);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

function resetRenderCounts(window: Page, topicIds: string[]): Promise<void> {
  return window.evaluate((ids) => {
    window.__yuruTopicViewRenderCounts ??= {};
    for (const id of ids) {
      window.__yuruTopicViewRenderCounts[id] = 0;
    }
  }, topicIds);
}

function readRenderCount(window: Page, topicId: string): Promise<number> {
  return window.evaluate((id) => window.__yuruTopicViewRenderCounts?.[id] ?? 0, topicId);
}
