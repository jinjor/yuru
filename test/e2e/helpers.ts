import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "playwright/test";
import type { AgentId } from "../../src/shared/agents";
import type { RepoListItem } from "../../src/shared/worktrees";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, realpathSync, readdirSync } from "node:fs";
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

export interface E2eContext {
  repoRoot: string;
  tmpHome: string;
  yuruHome: string;
  addCleanupDir(dir: string): void;
  cleanup(): Promise<void>;
}

export interface TaskWorktreeMetadataSeed {
  worktreePath: string;
  primarySessions?: Array<{
    provider: AgentId;
    agentSessionId: string;
    cwd?: string;
  }>;
}

export interface MetadataSeed {
  repos: Array<{
    id: string;
    repoPath: string;
    worktreeOrder?: string[];
  }>;
  taskWorktrees: Array<{
    repoId: string;
    worktreePath: string;
    primarySessions: Array<{
      provider: AgentId;
      agentSessionId: string;
      cwd?: string;
    }>;
  }>;
}

interface LaunchYuruOptions {
  disableBackgroundThrottlingForE2e?: boolean;
  env?: NodeJS.ProcessEnv;
}

// Provider TUIs treat a burst of characters as a paste and swallow the Enter
// that follows it, leaving the prompt sitting unsent in the input box. Typing at
// a human-ish pace keeps it a real keystroke sequence.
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

  // Hidden BrowserWindows are throttled by Electron by default. Keep that
  // production behavior, and disable throttling from the test harness only so
  // Playwright can drive the hidden renderer without long timer delays.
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
    // 購読の ID → [topic, params] の JSON。
    const subscriptions = new Map<string, string>();
    (globalThis as { __liveSubscriptions?: Map<string, string> }).__liveSubscriptions =
      subscriptions;
    ipcMain.removeHandler("live:subscribe");
    ipcMain.handle("live:subscribe", (event, subscriptionId, topic, params) => {
      subscriptions.set(subscriptionId as string, JSON.stringify([topic, params]));
      return subscribe(event, subscriptionId, topic, params);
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

// topic と params を購読しているコンポーネントに、main からその値が届いたことにする。
export async function pushLiveValue(
  app: ElectronApplication,
  topic: string,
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
    { key: JSON.stringify([topic, params]), value },
  );
}

// main が持つ今の値を読む。
export async function readLiveValue<T>(window: Page, topic: string, params: unknown[]): Promise<T> {
  return (await window.evaluate(
    ({ topic, params }) =>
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
        void window.yuru.invoke("live:subscribe", subscriptionId, topic as never, params);
      }),
    { topic, params },
  )) as T;
}

// 最初の repo の task worktree を名前で探し、その ID を返す。
export async function findTaskWorktreeId(window: Page, name: string): Promise<string> {
  const repos = await readLiveValue<RepoListItem[]>(window, "worktrees:repoList", []);
  const worktree = repos[0]?.taskWorktrees.find((entry) => entry.name === name);
  if (!worktree) {
    throw new Error(`The task worktree ${name} was not listed`);
  }
  return worktree.worktreeId;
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

export async function registerRepo(
  context: E2eContext,
  repoPath: string,
  taskWorktrees: TaskWorktreeMetadataSeed[] = [],
): Promise<string> {
  const repoId = randomUUID();
  await writeMetadata(context, {
    repos: [{ id: repoId, repoPath }],
    taskWorktrees: taskWorktrees.map((entry) => ({
      repoId,
      worktreePath: entry.worktreePath,
      primarySessions: entry.primarySessions ?? [],
    })),
  });
  return repoId;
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

// Codex shows a blocking "Update available" prompt in the TUI when a newer
// version is known and not yet dismissed. In a fresh isolated home the first run
// caches that result and the next run prompts, which freezes the resumed
// transcript. Pre-seed the cache with the update already dismissed and just
// checked so codex never prompts during a test.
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

export async function trustCodexProject(home: string, projectPath: string): Promise<void> {
  await appendFile(
    path.join(home, ".codex", "config.toml"),
    `[projects.${JSON.stringify(projectPath)}]\ntrust_level = "trusted"\n`,
  );
}

export async function trustClaudeProject(home: string, projectPath: string): Promise<void> {
  const dotClaudePath = path.join(home, ".claude.json");
  const dotClaude = JSON.parse(await readFile(dotClaudePath, "utf8")) as {
    projects: Record<string, unknown>;
  };
  dotClaude.projects[projectPath] = {
    hasTrustDialogAccepted: true,
    hasCompletedProjectOnboarding: true,
  };
  await writeFile(dotClaudePath, JSON.stringify(dotClaude));
}

// Simulates work done outside Yuru: runs the real Claude CLI headlessly inside
// `cwd` so it persists a genuine, resumable session there, then adds the history
// entry an interactive session would have written (headless `claude -p` does not
// write one) so Yuru's history-based resume lookup can find it. Returns the id.
export function createExternalClaudeSession(home: string, cwd: string, prompt: string): string {
  execFileSync("claude", ["-p", prompt], {
    cwd,
    env: { ...process.env, HOME: home },
    stdio: "ignore",
    timeout: 90_000,
  });
  const projectDir = path.join(home, ".claude", "projects", cwd.replace(/[/.]/g, "-"));
  const sessionFile = readdirSync(projectDir).find((entry) => entry.endsWith(".jsonl"));
  if (!sessionFile) {
    throw new Error(`No Claude session file was created under ${projectDir}`);
  }
  const sessionId = sessionFile.replace(/\.jsonl$/, "");
  appendFileSync(
    path.join(home, ".claude", "history.jsonl"),
    `${JSON.stringify({ sessionId, project: cwd, display: "", timestamp: Date.now() })}\n`,
  );
  return sessionId;
}

// Codex counterpart of createExternalClaudeSession: runs the real Codex CLI
// non-interactively inside `cwd` so it persists a genuine, resumable rollout
// recorded under that directory. Codex's session_meta carries the cwd, so Yuru
// discovers it as a suggested session without needing a separate history entry.
export function createExternalCodexSession(home: string, cwd: string, prompt: string): void {
  execFileSync("codex", ["exec", prompt], {
    cwd,
    env: { ...process.env, HOME: home },
    stdio: "ignore",
    timeout: 120_000,
  });
}

export async function seedClaudeStoredSession(
  home: string,
  options: {
    project: string;
    sessionId?: string;
    preview?: string;
    cwdEvidence?: string;
    timestamp?: number;
  },
): Promise<string> {
  const sessionId = options.sessionId ?? randomUUID();
  const timestamp = options.timestamp ?? Date.now();
  const sessionFilePath = claudeSessionFilePath(home, options.project, sessionId);
  await mkdir(path.dirname(sessionFilePath), { recursive: true });
  await mkdir(path.join(home, ".claude"), { recursive: true });
  await writeFile(
    path.join(home, ".claude", "history.jsonl"),
    `${JSON.stringify({ sessionId, project: options.project, display: "", timestamp })}\n`,
    { flag: "a" },
  );

  const lines: string[] = [];
  if (options.cwdEvidence) {
    lines.push(JSON.stringify({ sessionId, cwd: options.cwdEvidence }));
  }
  if (options.preview) {
    lines.push(
      JSON.stringify({
        type: "assistant",
        timestamp: new Date(timestamp).toISOString(),
        message: { role: "assistant", content: options.preview },
      }),
    );
  }
  await writeFile(sessionFilePath, `${lines.join("\n")}\n`);
  return sessionId;
}

export async function openMainTerminal(window: Page): Promise<void> {
  await worktreeCard(window, "terminal").click();
  await expect(visibleWorktreeView(window).locator(".xterm")).toBeVisible({ timeout: 10_000 });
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

// Home の見出し付きのまとまり (Sessions / Suggested / New session / Terminal)。
export function homeSection(window: Page, label: string): Locator {
  return sessionHome(window).getByRole("group", { name: label, exact: true });
}

// Home の Sessions に並ぶ primary session の行。行の名前は preview。
export function primarySessionRows(window: Page): Locator {
  return homeSection(window, "Sessions").getByRole("listitem");
}

// 行の本体のボタン。active なら表示し、inactive なら resume する。名前は行の preview と agent 名を
// 含むので、そのどちらかで選べる。同じ行の Detach は名前で区別される。
export function primarySessionButton(window: Page, name: string): Locator {
  return primarySessionRows(window).getByRole("button", { name });
}

export function newSessionButton(window: Page, provider: string): Locator {
  return homeSection(window, "New session").getByRole("button", { name: provider, exact: true });
}

// Home の Suggested に並ぶ session の行。行の名前は preview。
export function suggestedSessions(window: Page): Locator {
  return homeSection(window, "Suggested").getByRole("listitem");
}

export function suggestedSession(window: Page, preview: string): Locator {
  return homeSection(window, "Suggested").getByRole("listitem", { name: preview });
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

// 右の Explorer (Changes / Files / Search / Bookmarks のタブを持つパネル)。
export function explorerPanel(window: Page): Locator {
  return window.getByRole("complementary", { name: "Explorer" });
}

// Explorer の Search タブ。
export function codeSearch(window: Page): Locator {
  return window.getByRole("search", { name: "Code search" });
}

// Cmd+P で開くファイル名の検索。
export function fileSearch(window: Page): Locator {
  return window.getByRole("dialog", { name: "Search files" });
}

// Activity で hidden な WorktreeView の DOM も残る。role で探すと hidden な要素は
// 外れるので、表示中の WorktreeView (中央の列と右の Explorer) だけに scope できる。
export function visibleWorktreeView(window: Page): Locator {
  return window.getByRole("main").or(explorerPanel(window));
}

// 左のサイドバー (repo と worktree の一覧など)。
export function sidebar(window: Page): Locator {
  return window.getByRole("complementary", { name: "Sidebar" });
}

// repo の + から開く worktree の作成ダイアログ。
export function createWorktreeDialog(window: Page): Locator {
  return window.getByRole("dialog", { name: "Create Worktree" });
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
  return sidebar(window).getByRole("listitem");
}

// サイドバーの worktree のカード。選ばれているカードが aria-selected になる。
export function worktreeCards(window: Page): Locator {
  return sidebar(window).getByRole("option");
}

export function worktreeCard(window: Page, text: string): Locator {
  return worktreeCards(window).filter({ hasText: text });
}

export function claudeConversationCount(home: string, project: string): number {
  const dir = path.join(home, ".claude", "projects", project.replace(/[/.]/g, "-"));
  if (!existsSync(dir)) {
    return 0;
  }
  return readdirSync(dir).filter((entry) => entry.endsWith(".jsonl")).length;
}

// A completed, authenticated turn lands an assistant message in the session
// store. The CLIs write a session_meta row at boot before any turn, so merely
// counting session files does not prove a turn happened; checking for an
// assistant message does. The shapes below match the app's own session parsers.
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
      // Skip partial rows still being written by the CLI.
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

function claudeSessionFilePath(home: string, project: string, sessionId: string): string {
  return path.join(
    home,
    ".claude",
    "projects",
    project.replace(/[/.]/g, "-"),
    `${sessionId}.jsonl`,
  );
}
