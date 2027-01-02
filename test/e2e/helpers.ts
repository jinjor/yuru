import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright/test";
import type { AgentId } from "../../src/shared/agents";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export interface E2eContext {
  repoRoot: string;
  tmpHome: string;
  yuruHome: string;
  addCleanupDir(dir: string): void;
  cleanup(): Promise<void>;
}

export interface MetadataSeed {
  repos: Array<{
    id: string;
    repoPath: string;
  }>;
}

// topics.json に書く topic。省いた値は空で埋める。
export interface TopicSeed {
  id?: string;
  repoId: string;
  name: string;
  sessions?: Array<{
    sessionId?: string;
    provider: AgentId;
    agentSessionId: string | null;
    cwd: string;
  }>;
  worktrees?: Array<{ worktreePath: string; createdByTopic?: boolean }>;
  selectedWorktreeId?: string | null;
}

// kind: "main" は、廃止したターミナル専用カードを選んでいた頃の旧形式。
export type SelectionSeed = { kind: "main"; repoId: string } | { kind: "topic"; topicId: string };

export interface StoredTopicsFile {
  topics: Array<{
    id: string;
    repoId: string;
    name: string;
    sessions: Array<{
      sessionId: string;
      provider: AgentId;
      agentSessionId: string | null;
      cwd: string;
    }>;
    worktrees: Array<{ worktreePath: string; createdByTopic: boolean }>;
    selectedWorktreeId: string | null;
  }>;
  selection: SelectionSeed | null;
}

interface LaunchYuruOptions {
  disableBackgroundThrottlingForE2e?: boolean;
  env?: NodeJS.ProcessEnv;
}

// provider の TUI は短時間に連打された入力をペーストとみなして直後の Enter を飲み込み、
// プロンプトが未送信のまま入力欄に残る。人間らしい間隔で打鍵して通常のキー入力として届ける。
export const PROMPT_TYPE_DELAY_MS = 30;

export async function createE2eContext(): Promise<E2eContext> {
  const cleanupDirs: string[] = [];
  const tmpHome = await mkdtemp(path.join(tmpdir(), "yuru-e2e-home-"));
  const yuruHome = await mkdtemp(path.join(tmpdir(), "yuru-e2e-yuru-"));
  cleanupDirs.push(tmpHome, yuruHome);

  return {
    repoRoot: process.cwd(),
    tmpHome,
    yuruHome,
    addCleanupDir(dir) {
      cleanupDirs.push(dir);
    },
    async cleanup() {
      for (const dir of cleanupDirs.reverse()) {
        await rm(dir, { recursive: true, force: true });
      }
    },
  };
}

async function resolveE2eLogPath(logDir: string | undefined): Promise<string | undefined> {
  if (!logDir) {
    return undefined;
  }
  let testInfo: ReturnType<typeof test.info>;
  try {
    testInfo = test.info();
  } catch {
    return undefined;
  }
  await mkdir(logDir, { recursive: true });
  return path.join(logDir, `${testInfo.testId}__retry-${testInfo.retry}.jsonl`);
}

async function flushRenderCounts(window: Page): Promise<void> {
  const logPath = await resolveE2eLogPath(process.env.YURU_E2E_RENDER_LOG_DIR);
  if (!logPath) {
    return;
  }
  try {
    const counts = await window.evaluate(() => {
      const target = (
        globalThis as { __yuruRenderCounts?: { commits: number; renders: number } }
      ).__yuruRenderCounts;
      if (!target) {
        return null;
      }
      const snapshot = { commits: target.commits, renders: target.renders };
      target.commits = 0;
      target.renders = 0;
      return snapshot;
    });
    if (counts && (counts.commits > 0 || counts.renders > 0)) {
      appendFileSync(logPath, `${JSON.stringify(counts)}\n`);
    }
  } catch {
    // 既に閉じたウィンドウやクラッシュした renderer からは読めない。
  }
}

export async function launchYuru(
  context: E2eContext,
  options: LaunchYuruOptions = {},
): Promise<ElectronApplication> {
  const execLogPath =
    options.env?.YURU_EXEC_LOG_PATH ?? (await resolveE2eLogPath(process.env.YURU_E2E_EXEC_LOG_DIR));
  const app = await electron.launch({
    args: [context.repoRoot],
    cwd: context.repoRoot,
    env: {
      ...process.env,
      ...options.env,
      ...(execLogPath ? { YURU_EXEC_LOG_PATH: execLogPath } : {}),
      HOME: context.tmpHome,
      YURU_E2E_HIDE_WINDOW: process.env.YURU_E2E_SHOW_WINDOW === "1" ? "0" : "1",
      ...(process.env.YURU_E2E_RENDER_LOG_DIR ? { YURU_E2E_RENDER_COUNTS: "1" } : {}),
      YURU_HOME: context.yuruHome,
    },
  });

  await app.firstWindow();

  // 隠したウィンドウには OS のフォーカスが来ないので、main はずっとフォーカスがないと思い、
  // フォーカス中だけの読み直しが止まったままになる。Playwright がページのフォーカスを
  // 見せかけるのと同じく、ハーネスからウィンドウにフォーカスが来たことにする。main が
  // フォーカスの知らせを受け取れるようになってから送る。
  await app.evaluate(async ({ app: electronApp, BrowserWindow }) => {
    while (electronApp.listenerCount("browser-window-focus") === 0) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    BrowserWindow.getAllWindows()[0]?.emit("focus");
  });

  // 非表示の BrowserWindow は Electron の既定でスロットリングされる。本番の挙動は保ちつつ、
  // Playwright が非表示 renderer を長いタイマー遅延なしで操作できるようテストハーネス側でのみ無効化する。
  if (options.disableBackgroundThrottlingForE2e !== false) {
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.webContents.setBackgroundThrottling(false);
    });
  }

  return app;
}

export async function launchWindow(
  context: E2eContext,
  options: LaunchYuruOptions = {},
): Promise<{
  app: ElectronApplication;
  window: Page;
}> {
  const app = await launchYuru(context, options);
  return {
    app,
    window: await app.firstWindow(),
  };
}

// main が受けた live の購読を記録し、pushLiveValue で main から値が届いたことにできるようにする。
// 記録できるのは呼んだ後の購読だけなので、画面を読み込み直して購読をやり直させる。
// ipcMain は登録済みの処理を返さないので、内部の表から取る。
export async function recordLiveSubscriptions(
  app: ElectronApplication,
  window: Page,
): Promise<void> {
  // 起動直後は、まだ main が IPC の受け口を登録していないことがある。
  await expect
    .poll(() =>
      app.evaluate(({ ipcMain }) =>
        (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })._invokeHandlers.has(
          "live:subscribe",
        ),
      ),
    )
    .toBe(true);
  await app.evaluate(({ ipcMain }) => {
    type Handler = (...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const subscribe = handlers.get("live:subscribe");
    const unsubscribe = handlers.get("live:unsubscribe");
    if (!subscribe || !unsubscribe) {
      throw new Error("live:subscribe and live:unsubscribe are not registered");
    }
    // 購読の ID → [channel, params] の JSON。
    const subscriptions = new Map<string, string>();
    (globalThis as { __liveSubscriptions?: Map<string, string> }).__liveSubscriptions =
      subscriptions;
    ipcMain.removeHandler("live:subscribe");
    ipcMain.handle("live:subscribe", (event, subscriptionId, channel, params) => {
      subscriptions.set(subscriptionId as string, JSON.stringify([channel, params]));
      return subscribe(event, subscriptionId, channel, params);
    });
    ipcMain.removeHandler("live:unsubscribe");
    ipcMain.handle("live:unsubscribe", (event, subscriptionId) => {
      subscriptions.delete(subscriptionId as string);
      return unsubscribe(event, subscriptionId);
    });
  });
  await flushRenderCounts(window);
  await window.reload();
}

// channel と params を購読しているコンポーネントに、main からその値が届いたことにする。
export async function pushLiveValue(
  app: ElectronApplication,
  channel: string,
  params: unknown[],
  value: unknown,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, { key, value }) => {
      const subscriptions = (globalThis as { __liveSubscriptions?: Map<string, string> })
        .__liveSubscriptions;
      if (!subscriptions) {
        throw new Error("Call recordLiveSubscriptions first");
      }
      for (const [subscriptionId, subscriptionKey] of subscriptions) {
        if (subscriptionKey === key) {
          BrowserWindow.getAllWindows()[0]?.webContents.send("live:value", subscriptionId, value);
        }
      }
    },
    { key: JSON.stringify([channel, params]), value },
  );
}

// main が持つ今の値を読む。
export async function readLiveValue<T>(window: Page, channel: string, params: unknown[]): Promise<T> {
  return (await window.evaluate(
    ({ channel, params }) =>
      new Promise((resolve) => {
        const subscriptionId = crypto.randomUUID();
        const stop = window.yuru.on("live:value", (id, value) => {
          if (id !== subscriptionId) {
            return;
          }
          stop();
          void window.yuru.invoke("live:unsubscribe", subscriptionId);
          resolve(value);
        });
        void window.yuru.invoke("live:subscribe", subscriptionId, channel as never, params);
      }),
    { channel, params },
  )) as T;
}

// 外部ブラウザで開く代わりに、開こうとした URL を main に記録する。
export async function stubOpenExternal(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as { __openedExternalUrls?: string[] }).__openedExternalUrls = opened;
    shell.openExternal = async (url: string) => {
      opened.push(url);
    };
  });
}

export function openedExternalUrls(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(
    () => (globalThis as { __openedExternalUrls?: string[] }).__openedExternalUrls ?? [],
  );
}

export async function closeYuru(app: ElectronApplication | null): Promise<void> {
  if (!app) {
    return;
  }
  const proc = app.process();
  if (proc.exitCode !== null || proc.signalCode !== null) {
    return;
  }

  for (const win of app.windows()) {
    await flushRenderCounts(win);
  }

  await app.evaluate(({ app }) => {
    app.quit();
  });
  await new Promise<void>((resolve) => {
    if (proc.exitCode !== null || proc.signalCode !== null) {
      resolve();
      return;
    }
    proc.once("exit", () => resolve());
  });
}

export async function createCommittedRepo(
  context: E2eContext,
  files: Record<string, string> = { "README.md": "# e2e\n" },
): Promise<string> {
  const repoDir = await createEmptyRepo(context);
  await writeFiles(repoDir, files);
  git(["add", "."], repoDir);
  git(["commit", "-m", "init"], repoDir);
  return repoDir;
}

export async function createEmptyRepo(context: E2eContext): Promise<string> {
  const repoDir = realpathSync(await mkdtemp(path.join(tmpdir(), "yuru-e2e-repo-")));
  context.addCleanupDir(repoDir);
  git(["init", "-b", "main"], repoDir);
  git(["config", "user.email", "e2e@example.com"], repoDir);
  git(["config", "user.name", "E2E"], repoDir);
  return repoDir;
}

export async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  await Promise.all(
    Object.entries(files).map(async ([relativePath, content]) => {
      const filePath = path.join(root, relativePath);
      await mkdir(path.dirname(filePath), { recursive: true });
      await writeFile(filePath, content);
    }),
  );
}

export function git(args: string[], cwd: string): void {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  execFileSync("git", args, { cwd, env, stdio: "ignore" });
}

export function gitOutput(args: string[], cwd: string): string {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_WORK_TREE;
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

export async function createGitWorktree(
  context: E2eContext,
  repoDir: string,
  branchName: string,
  options: { detached?: boolean; worktreeName?: string } = {},
): Promise<string> {
  const parentDir = realpathSync(await mkdtemp(path.join(tmpdir(), "yuru-e2e-worktrees-")));
  context.addCleanupDir(parentDir);
  const worktreePath = path.join(parentDir, options.worktreeName ?? branchName.replace(/\//g, "-"));
  if (options.detached) {
    git(["worktree", "add", "--detach", worktreePath, "HEAD"], repoDir);
  } else {
    git(["worktree", "add", "-b", branchName, worktreePath], repoDir);
  }
  return worktreePath;
}

export async function registerRepo(context: E2eContext, repoPath: string): Promise<string> {
  const repoId = randomUUID();
  await writeMetadata(context, { repos: [{ id: repoId, repoPath }] });
  return repoId;
}

// topics.json を書き、topic の ID を返す。並びは repo ごとの表示順。
export async function seedTopics(
  context: E2eContext,
  topics: TopicSeed[],
  selection: SelectionSeed | null = null,
): Promise<string[]> {
  const stored: StoredTopicsFile = {
    topics: topics.map((topic) => ({
      id: topic.id ?? randomUUID(),
      repoId: topic.repoId,
      name: topic.name,
      sessions: (topic.sessions ?? []).map((session) => ({
        sessionId: session.sessionId ?? randomUUID(),
        provider: session.provider,
        agentSessionId: session.agentSessionId,
        cwd: session.cwd,
      })),
      worktrees: (topic.worktrees ?? []).map((worktree) => ({
        worktreePath: worktree.worktreePath,
        createdByTopic: worktree.createdByTopic ?? false,
      })),
      selectedWorktreeId: topic.selectedWorktreeId ?? null,
    })),
    selection,
  };
  await writeFile(topicsPath(context), `${JSON.stringify(stored, null, 2)}\n`);
  return stored.topics.map((topic) => topic.id);
}

export async function readTopics(context: E2eContext): Promise<StoredTopicsFile> {
  return JSON.parse(await readFile(topicsPath(context), "utf8")) as StoredTopicsFile;
}

export async function writeMetadata(context: E2eContext, metadata: MetadataSeed): Promise<void> {
  await writeFile(metadataPath(context), `${JSON.stringify(metadata, null, 2)}\n`);
}

export async function readMetadata(context: E2eContext): Promise<MetadataSeed> {
  return JSON.parse(await readFile(metadataPath(context), "utf8")) as MetadataSeed;
}

export async function seedClaudeHome(home: string, trustedRepoPath: string): Promise<void> {
  const credentials = execFileSync(
    "security",
    ["find-generic-password", "-s", "Claude Code-credentials", "-w"],
    { encoding: "utf8" },
  );
  const claudeDir = path.join(home, ".claude");
  await mkdir(claudeDir, { recursive: true });
  await writeFile(path.join(claudeDir, ".credentials.json"), credentials, { mode: 0o600 });
  await writeFile(
    path.join(home, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      projects: {
        [trustedRepoPath]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true },
      },
    }),
  );
}

export async function seedCodexHome(
  home: string,
  trustedRepoPath: string,
  model = "gpt-5.6-luna",
): Promise<void> {
  const codexDir = path.join(home, ".codex");
  await mkdir(codexDir, { recursive: true });
  await copyFile(path.join(homedir(), ".codex", "auth.json"), path.join(codexDir, "auth.json"));
  await writeFile(
    path.join(codexDir, "config.toml"),
    [
      `model = ${JSON.stringify(model)}`,
      "",
      "[notice]",
      "hide_rate_limit_model_nudge = true",
      "",
      `[projects.${JSON.stringify(trustedRepoPath)}]`,
      `trust_level = "trusted"`,
      "",
    ].join("\n"),
  );
  await seedCodexVersionCheck(codexDir);
}

// Codex は未確認の新しいバージョンを検知すると TUI にブロッキングな "Update available"
// プロンプトを出す。隔離 HOME では初回実行がその結果をキャッシュして次回実行でプロンプトが出てしまい、
// resume した transcript が止まる。テスト中にプロンプトが出ないよう、確認済み・直近チェック済みの
// キャッシュをあらかじめ仕込んでおく。
async function seedCodexVersionCheck(codexDir: string): Promise<void> {
  const real = JSON.parse(readFileSync(path.join(homedir(), ".codex", "version.json"), "utf8")) as {
    latest_version: string;
  };
  await writeFile(
    path.join(codexDir, "version.json"),
    JSON.stringify({
      latest_version: real.latest_version,
      last_checked_at: new Date().toISOString(),
      dismissed_version: real.latest_version,
    }),
  );
}

// 1 つ目の repo に topic を 1 つ用意して選んだ状態でウィンドウを開く。
export async function launchTopicWindow(
  context: E2eContext,
  repoPath: string,
): Promise<{ app: ElectronApplication; window: Page }> {
  const repoId = await registerRepo(context, repoPath);
  const topicId = randomUUID();
  await seedTopics(context, [{ id: topicId, repoId, name: "Work" }], { kind: "topic", topicId });
  const launched = await launchWindow(context);
  try {
    await expect(explorerPanel(launched.window)).toBeVisible();
    return launched;
  } catch (error) {
    await closeYuru(launched.app);
    throw error;
  }
}

// 最初の repo に素のターミナルを開いた topic を用意して選ぶ。
// 2 回目からは、その topic を選び直すだけで新しいターミナルは開かない。
export async function openTopicTerminal(window: Page): Promise<void> {
  const name = "Shell work";
  if ((await topicCard(window, name).count()) > 0) {
    await topicCard(window, name).click();
    await expect(visibleWorktreeView(window).locator(".xterm")).toBeVisible({ timeout: 10_000 });
    return;
  }
  await createTopic(window, repoGroups(window).first(), name);
  await openTerminalFromHome(window);
}

export async function createTopic(window: Page, repo: Locator, name: string): Promise<void> {
  await repo.getByRole("button", { name: "New topic" }).click();
  await createTopicDialog(window).getByRole("textbox", { name: "Topic name" }).fill(name);
  await createTopicDialog(window).getByRole("button", { name: "Create" }).click();
  await expect(createTopicDialog(window)).toHaveCount(0);
  await expect(topicCard(window, name)).toHaveAttribute("aria-selected", "true");
}

// 表示中の topic の Home から素のターミナルを開き、そのタブが表示されるまで待つ。
export async function openTerminalFromHome(window: Page): Promise<void> {
  await openTerminalButton(window).click();
  await expect(visibleWorktreeView(window).locator(".xterm")).toBeVisible({ timeout: 10_000 });
}

export function openTerminalButton(window: Page): Locator {
  return homeSection(window, "Terminal").getByRole("button", { name: "Open Terminal", exact: true });
}

// ヘッダはファイル名とディレクトリを分けて出すので、両者をまとめて検証する。
// ディレクトリの title には全体のパスが入っている。
export async function expectPreviewPath(window: Page, fullPath: string): Promise<void> {
  const panel = codePanel(window);
  const lastSlash = fullPath.lastIndexOf("/");
  const name = lastSlash < 0 ? fullPath : fullPath.slice(lastSlash + 1);
  await expect(panel.getByRole("heading", { name, exact: true })).toBeVisible();
  if (lastSlash >= 0) {
    await expect(panel.getByTitle(fullPath, { exact: true })).toHaveText(
      fullPath.slice(0, lastSlash),
    );
  }
}

// 中央の列の Home タブの中身。session の一覧と、新しい session の起動がある。
export function sessionHome(window: Page): Locator {
  return window.getByRole("region", { name: "Home" });
}

// Home の見出し付きのまとまり (Sessions / New session / Terminal)。
export function homeSection(window: Page, label: string): Locator {
  return sessionHome(window).getByRole("group", { name: label, exact: true });
}

// Home の Sessions に並ぶ topic の session の行。行の名前は preview。
export function sessionRows(window: Page): Locator {
  return homeSection(window, "Sessions").getByRole("listitem");
}

// 行の本体のボタン。active なら表示し、inactive なら resume する。名前は行の preview と agent 名を
// 含むので、そのどちらかで選べる。同じ行の Detach は名前で区別される。
export function sessionButton(window: Page, name: string | RegExp): Locator {
  return sessionRows(window).getByRole("button", { name });
}

export function newSessionButton(window: Page, provider: string): Locator {
  return homeSection(window, "New session").getByRole("button", { name: provider, exact: true });
}

// 中央の列のタブ。Home のタブはアイコンだけで文字を持たないので、文字のあるタブが runtime のタブ。
export function terminalHomeTab(window: Page): Locator {
  return window.getByRole("main").getByRole("tab", { name: "Home", exact: true });
}

export function terminalRuntimeTabs(window: Page): Locator {
  return window.getByRole("main").getByRole("tab").filter({ hasText: /\S/ });
}

// ファイルを開いているパネル。
export function codePanel(window: Page): Locator {
  return window.getByRole("region", { name: "Code panel" });
}

// 右の Explorer (Changes / Files / Search のタブを持つパネル)。
export function explorerPanel(window: Page): Locator {
  return window.getByRole("region", { name: "Explorer" });
}

// 右ペイン。Bookmarks と WORKTREES と Explorer を持つ。
export function rightPane(window: Page): Locator {
  return window.getByRole("complementary", { name: "Right pane" });
}

export function worktreeList(window: Page): Locator {
  return rightPane(window).getByRole("listbox", { name: "Worktrees" });
}

// 右ペインの worktree の行。名前は main / worktree 名 / {repo}/{worktree}。
export function worktreeRow(window: Page, label: string): Locator {
  return worktreeList(window).getByRole("option", { name: label, exact: true });
}

// 右ペインの Bookmarks 欄。
export function bookmarksPane(window: Page): Locator {
  return rightPane(window).getByRole("region", { name: "Bookmarks" });
}

export function addBookmarkDialog(window: Page): Locator {
  return window.getByRole("dialog", { name: "Add Bookmark" });
}

// + から Add Bookmark ダイアログを開いて 1 件登録し、閉じるまで待つ。
export async function addBookmarkFromModal(window: Page, value: string): Promise<void> {
  await bookmarksPane(window).getByRole("button", { name: "Add bookmark" }).click();
  const dialog = addBookmarkDialog(window);
  await expect(dialog).toBeVisible();
  const input = dialog.getByPlaceholder("Add URL or /tmp/file.md");
  await input.fill(value);
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
}

// Explorer の Search タブ。
export function codeSearch(window: Page): Locator {
  return window.getByRole("search", { name: "Code search" });
}

// Cmd+P で開くファイル名の検索。
export function fileSearch(window: Page): Locator {
  return window.getByRole("dialog", { name: "Search files" });
}

// Activity で hidden な topic の画面の DOM も残る。role で探すと hidden な要素は
// 外れるので、表示中の画面 (中央の列と右ペイン) だけに scope できる。
export function visibleWorktreeView(window: Page): Locator {
  return window.getByRole("main").or(rightPane(window));
}

// 左のサイドバー (repo と worktree の一覧など)。
export function sidebar(window: Page): Locator {
  return window.getByRole("complementary", { name: "Sidebar" });
}

// repo の + から開く topic の作成ダイアログ。
export function createTopicDialog(window: Page): Locator {
  return window.getByRole("dialog", { name: "Create Topic" });
}

export function renameTopicDialog(window: Page): Locator {
  return window.getByRole("dialog", { name: "Rename Topic" });
}

// topic カードの ⋮ → Close topic… で開く確認ダイアログ。
export function closeTopicDialog(window: Page): Locator {
  return window.getByRole("dialog", { name: /^Close "/ });
}

// worktree の削除の確認ダイアログ。force が要ると見出しが Force remove worktree に変わる。
export function removalDialog(window: Page): Locator {
  return window.getByRole("dialog", { name: /remove worktree$/i });
}

// 削除を進めるボタン。状況に応じて Remove / Force remove / Stop and remove などになる。
export function removeButton(window: Page): Locator {
  return removalDialog(window).getByRole("button", { name: /remove/i });
}

// サイドバー下部の Errors 行。押すとエラーの一覧を開く。
export function errorsRow(window: Page): Locator {
  return sidebar(window).getByRole("button", { name: /^Errors/ });
}

export function errorLog(window: Page): Locator {
  return window.getByRole("dialog", { name: "Errors" });
}

// サイドバーの repo のまとまり。名前は repo のパス。
export function repoGroup(window: Page, repoPath: string): Locator {
  return sidebar(window).getByRole("listitem", { name: repoPath, exact: true });
}

export function repoGroups(window: Page): Locator {
  return sidebar(window)
    .getByRole("list", { name: "Repos" })
    .getByRole("listitem", { name: /^\// });
}

// サイドバーの topic カード。選ばれているカードが aria-selected になる。
export function sidebarCards(window: Page): Locator {
  return sidebar(window).getByRole("option");
}

export function topicCard(window: Page, name: string): Locator {
  return sidebar(window).getByRole("option", { name, exact: true });
}

// topic を選び、右ペインでその worktree を選ぶ。
export async function selectTopicWorktree(
  window: Page,
  topicName: string,
  worktreeLabel: string,
): Promise<void> {
  await topicCard(window, topicName).click();
  await worktreeRow(window, worktreeLabel).click();
  await expect(worktreeRow(window, worktreeLabel)).toHaveAttribute("aria-selected", "true");
}

// topic カードの ⋮ から項目を選ぶ。
export async function openTopicMenuItem(
  window: Page,
  topicName: string,
  item: "Rename topic…" | "Close topic…",
): Promise<void> {
  const card = topicCard(window, topicName);
  await card.hover();
  await card.getByRole("button", { name: "More actions" }).click();
  await sidebar(window).getByRole("menuitem", { name: item }).click();
}

export function claudeConversationCount(home: string, project: string): number {
  const dir = path.join(home, ".claude", "projects", project.replace(/[/.]/g, "-"));
  if (!existsSync(dir)) {
    return 0;
  }
  return readdirSync(dir).filter((entry) => entry.endsWith(".jsonl")).length;
}

// 認証済みの 1 ターンが完了すると session ストアにアシスタントメッセージが保存される。
// CLI はターン前に起動時点で session_meta 行を書くため、session ファイル数だけではターン完了の
// 証明にならず、アシスタントメッセージの有無で確かめる。下の構造はアプリ側のパーサーと揃えている。
export function claudeHasAssistantReply(home: string, project: string): boolean {
  const dir = path.join(home, ".claude", "projects", project.replace(/[/.]/g, "-"));
  if (!existsSync(dir)) {
    return false;
  }
  return readdirSync(dir)
    .filter((entry) => entry.endsWith(".jsonl"))
    .some((entry) =>
      jsonLines(path.join(dir, entry)).some((row) => {
        const line = row as { type?: unknown; message?: { role?: unknown } };
        return line.type === "assistant" && line.message?.role === "assistant";
      }),
    );
}

export function codexHasAssistantReply(home: string): boolean {
  const sessionsDir = path.join(home, ".codex", "sessions");
  if (!existsSync(sessionsDir)) {
    return false;
  }
  return readdirSync(sessionsDir, { recursive: true })
    .filter((entry): entry is string => typeof entry === "string" && entry.endsWith(".jsonl"))
    .some((entry) =>
      jsonLines(path.join(sessionsDir, entry)).some((row) => {
        const line = row as { type?: unknown; payload?: { type?: unknown; role?: unknown } };
        return (
          line.type === "response_item" &&
          line.payload?.type === "message" &&
          line.payload.role === "assistant"
        );
      }),
    );
}

function jsonLines(filePath: string): unknown[] {
  const rows: unknown[] = [];
  for (const line of readFileSync(filePath, "utf8").split("\n")) {
    if (!line) {
      continue;
    }
    try {
      rows.push(JSON.parse(line));
    } catch {
      // CLI が書き込み途中の不完全な行は飛ばす。
    }
  }
  return rows;
}

export function codexConversationCount(home: string): number {
  const sessionsDir = path.join(home, ".codex", "sessions");
  if (!existsSync(sessionsDir)) {
    return 0;
  }
  return readdirSync(sessionsDir, { recursive: true }).filter(
    (entry) => typeof entry === "string" && entry.endsWith(".jsonl"),
  ).length;
}

function metadataPath(context: E2eContext): string {
  return path.join(context.yuruHome, "metadata.json");
}

export function topicsPath(context: E2eContext): string {
  return path.join(context.yuruHome, "topics.json");
}
