import { app, BrowserWindow, protocol } from "electron";
import type { IpcMainInvokeEvent } from "electron";
import path from "path";
import { loadRepos } from "./repos/metadata.js";
import { cleanupBrokenRepos, cleanupStaleTaskWorktrees } from "./repos/maintenance.js";
import { WorktreeWatcher } from "./repos/watcher.js";
import { Sessions } from "./features/sessions/index.js";
import { sessionsHandlers } from "./features/sessions/handlers.js";
import { APP_NAME, getWindowTitleForAppPath } from "./app-title.js";
import {
  listErrorNotices,
  recordAppError,
  recordAppWarning,
  setErrorNoticesListener,
} from "./errors/center.js";
import { toAppError } from "./errors/app-error.js";
import { registerCommandHandlers, registerMessageHandlers, sendEvent } from "./app/ipc.js";
import { Live } from "./app/live.js";
import { installApplicationMenu } from "./app/menu.js";
import {
  configureBrowserPermissions,
  configureBrowserRequests,
  isHtmlPreviewUrl,
  isPdfFrame,
  registerPreviewProtocols,
} from "./app/preview-protocols.js";
import { showFilePathContextMenu, showImageContextMenu } from "./app/context-menu.js";
import {
  Bookmarks,
  loadAllBookmarks,
  removeWorktreeBookmarks,
  updateBookmarkTitles,
} from "./features/bookmarks/index.js";
import { loadGitState, removeFileReviews } from "./features/review/index.js";
import { openExternalUrl } from "./open-external.js";
import { Worktrees } from "./features/worktrees/index.js";
import { worktreesHandlers } from "./features/worktrees/handlers.js";
import { GitHubStatus } from "./features/github/index.js";
import { githubHandlers } from "./features/github/handlers.js";
import { bookmarkHandlers } from "./features/bookmarks/handlers.js";
import { reviewHandlers } from "./features/review/handlers.js";
import { WorktreeFiles } from "./features/worktree-files/index.js";
import { filesHandlers } from "./features/worktree-files/handlers.js";
import { CodeSearch } from "./features/code-search/index.js";
import { searchHandlers } from "./features/code-search/handlers.js";
import type { EventName, Events } from "../shared/ipc.js";
import { PlanUsageMonitor, resolveCommandPaths, getAgent, agents } from "./agents/index.js";
import {
  canUpdateYuru,
  createYuruUpdateRunner,
  YuruUpdater,
} from "./features/yuru-update/index.js";
import { yuruUpdateHandlers } from "./features/yuru-update/handlers.js";
import { errorsHandlers } from "./features/errors/handlers.js";
import type { ProviderPlanUsage, RateLimitStop } from "../shared/usage.js";
import {
  HTML_PREVIEW_SCHEME,
  HtmlPreviewGrants,
  PDF_PREVIEW_SCHEME,
  PDF_VIEWER_ORIGIN,
  PdfPreviewGrants,
  Preview,
} from "./features/preview/index.js";
import { previewHandlers } from "./features/preview/handlers.js";
import {
  createApiRequestHandler,
  getApiSocketPath,
  startApiServer,
  type ApiServer,
} from "./api/server.js";
import { materializeYuruSkill } from "./api/skill-materializer.js";

let mainWindow: BrowserWindow | null = null;
let worktreeWatcher: WorktreeWatcher | null = null;
let apiServer: ApiServer | null = null;
let servicesStopped = false;
let servicesStopping: Promise<void> | null = null;

const HIDE_WINDOW_FOR_E2E = process.env.YURU_E2E_HIDE_WINDOW === "1";
// YURU_SAVE_ENERGY=0 で起動すると、フォーカスが戻ったときにすぐ読み直すのをやめ、重い読み直しも
// フォーカスにかかわらず続ける。画面の鮮度への影響を比べるためのもの。
const saveEnergy = process.env.YURU_SAVE_ENERGY !== "0";
const apiSocketPath = getApiSocketPath();
const yuruCliPath = path.join(app.getAppPath(), "scripts", "yuru-cli", "index.mjs");
const yuruSkillSourcePath = path.join(app.getAppPath(), "skills", "yuru", "SKILL.md");

app.setName(APP_NAME);

protocol.registerSchemesAsPrivileged([
  {
    scheme: PDF_PREVIEW_SCHEME,
    privileges: { secure: true, standard: true, supportFetchAPI: true },
  },
  {
    scheme: HTML_PREVIEW_SCHEME,
    privileges: {
      corsEnabled: true,
      secure: true,
      standard: true,
      supportFetchAPI: true,
    },
  },
]);

const htmlPreviewGrants = new HtmlPreviewGrants();
const pdfPreviewGrants = new PdfPreviewGrants();
const preview = new Preview({ htmlGrants: htmlPreviewGrants, pdfGrants: pdfPreviewGrants });

const files = new WorktreeFiles();
const codeSearch = new CodeSearch();

const github = new GitHubStatus({
  loadBookmarks: loadAllBookmarks,
  updateBookmarkTitles,
  pullRequestChanged: (worktreeId) => sessions.refreshWorktreeDetail(worktreeId),
  bookmarksChanged: sendBookmarksChanged,
});

const worktrees = new Worktrees({
  stopTerminalRuntimes: (worktreePath) => sessions.stopTerminalRuntimesForWorktree(worktreePath),
  worktreeRemoved: (worktreeId, worktreePath) => {
    codeSearch.cancel(worktreeId);
    files.stopWatchingRoot(worktreePath);
    removeFileReviews(worktreePath);
    removeWorktreeBookmarks(worktreePath);
  },
  watchRepo: addWorktreeWatcherRepo,
  notifyRepoListChanged: sendRepoListChanged,
});

const sessions = new Sessions(
  {
    ptyData: sendPtyData,
    terminalRuntimeExited: sendTerminalRuntimeExited,
    worktreeDetailChanged: sendWorktreeDetailChanged,
    repoListChanged: sendRepoListChanged,
    rateLimitStopsChanged: sendRateLimitStopsChanged,
    bookmarksChanged: sendBookmarksChanged,
    refreshPlanUsage: () => {
      void planUsageMonitor.refreshOnce();
    },
    refreshWorktreeWatcher,
    addWorktreeWatcherRepo,
  },
  {
    apiSocketPath,
    yuruCliPath,
  },
  { github, worktrees },
);

const bookmarks = new Bookmarks({
  getGitHubItem: (target) => github.getItem(target),
  refreshGitHubItems: () => github.refresh(),
  notifyChanged: sendBookmarksChanged,
});

const live = new Live(
  {
    errors: { load: () => listErrorNotices() },
    "usage:planUsages": { load: () => latestPlanUsages },
    "usage:rateLimitStops": { load: () => latestRateLimitStops },
    repos: { load: () => worktrees.listRepos() },
    "files:directory": {
      load: (rootPath, relativePath) => files.listDirectory(rootPath, relativePath),
      attach: ([rootPath, relativePath], invalidate) =>
        files.watchDirectory(rootPath, relativePath, invalidate),
    },
    "yuruUpdate:state": { load: () => yuruUpdater.getState() },
    bookmarks: { load: (worktreeId) => bookmarks.list(worktreeId) },
    "worktree:detail": {
      load: (worktreeId) => sessions.getWorktreeDetail(worktreeId),
      warnOnChangeFailure: true,
    },
    "worktreeSession:suggested": {
      load: (worktreeId, primarySessionKeys) =>
        worktreeId === null ? [] : sessions.suggestedSessions(worktreeId, primarySessionKeys),
      attach:
        ([worktreeId, primarySessionKeys]) =>
        () => {
          if (worktreeId !== null) {
            sessions.forgetSuggestedSessions(worktreeId, primarySessionKeys);
          }
        },
    },
    // リポジトリの大きさに比例して重くなるので、省エネのときはフォーカス中だけ読み直す。
    "review:gitState": {
      load: loadGitState,
      poll: { intervalMs: 3000, whileFocused: saveEnergy },
    },
    // 中身が動きうるファイルだけ、表示している間は追いかける。
    "preview:diffDocument": {
      load: (worktreeId, filePath, scope) =>
        preview.diffDocument(worktreeId, filePath, scope ?? undefined),
      poll: { intervalMs: 3000, enabled: (_worktreeId, _filePath, _scope, follow) => follow },
    },
    "preview:mediaDocument": {
      load: (worktreeId, filePath, scope) =>
        preview.mediaDocument(worktreeId, filePath, scope ?? undefined),
      poll: { intervalMs: 3000, enabled: (_worktreeId, _filePath, _scope, follow) => follow },
    },
  },
  (subscriptionId, value) => sendToRenderer("live:value", subscriptionId, value),
  { refreshOnReturn: saveEnergy },
);

setErrorNoticesListener(sendErrorNoticesChanged);

// プランの利用状況のポーリング。PR と同じくフォーカス中だけ動く。この結果が
// 「どの provider を出すか」も決めるので、起動直後にも 1 回走らせる。
const planUsageMonitor = new PlanUsageMonitor({
  listProviders: () =>
    Object.values(agents).map((agent) => ({
      provider: agent.definition.id,
      command: agent.command,
    })),
  resolveCommandPaths: (commands) => resolveCommandPaths(commands),
  loadPlanUsage: (provider, commandPath) => getAgent(provider).loadPlanUsage(commandPath),
  planUsageChanged: sendProviderPlanUsageChanged,
});

// 画面からの Yuru 自身の更新。更新できるのは、いま動いているのが差し替え対象の
// Yuru.app 自身のときだけ (開発版は unavailable になる)。
const yuruUpdater = new YuruUpdater({
  canUpdate: canUpdateYuru({
    platform: process.platform,
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
  }),
  runner: createYuruUpdateRunner(),
  stateChanged: () => live.invalidate("yuruUpdate:state"),
  recordError: (error) => {
    recordAppError(error);
  },
  quit: () => {
    app.quit();
  },
});

function sendToRenderer<K extends EventName>(name: K, ...args: Events[K]): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  sendEvent(mainWindow.webContents, name, ...args);
}

function sendPtyData(terminalRuntimeId: string, data: string): void {
  sendToRenderer("pty:data", terminalRuntimeId, data);
}

function sendTerminalRuntimeExited(terminalRuntimeId: string): void {
  sendToRenderer("terminalRuntime:exited", terminalRuntimeId);
}

// 提案する session の行は、その session が primary になっている worktree の表示状態から写すので、
// どの worktree が変わっても読み直す。
function sendWorktreeDetailChanged(worktreeId: string): void {
  live.invalidate("worktree:detail", (detailWorktreeId) => detailWorktreeId === worktreeId);
  live.invalidate("worktreeSession:suggested");
}

function sendBookmarksChanged(worktreeId: string): void {
  live.invalidate("bookmarks", (bookmarksWorktreeId) => bookmarksWorktreeId === worktreeId);
}

// 最後に取れたプランの利用状況と rate limit の停止。購読が始まったときに今の値として配る。
let latestPlanUsages: ProviderPlanUsage[] = [];
let latestRateLimitStops: RateLimitStop[] = [];

function sendRateLimitStopsChanged(stops: RateLimitStop[]): void {
  latestRateLimitStops = stops;
  live.invalidate("usage:rateLimitStops");
}

function sendProviderPlanUsageChanged(usages: ProviderPlanUsage[]): void {
  latestPlanUsages = usages;
  void sessions.refreshRateLimitStops(usages);
  live.invalidate("usage:planUsages");
}

function sendRepoListChanged(): void {
  live.invalidate("repos");
}

function sendErrorNoticesChanged(): void {
  live.invalidate("errors");
}

function addWorktreeWatcherRepo(repoPath: string): void {
  worktreeWatcher?.addRepo(repoPath);
}

async function createWindow(): Promise<void> {
  const windowTitle = await getWindowTitleForAppPath(app.getAppPath());
  mainWindow = new BrowserWindow({
    title: windowTitle,
    width: 1525,
    height: 900,
    show: !HIDE_WINDOW_FOR_E2E,
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      plugins: true,
      // sandbox と contextIsolation を維持したまま、iframe でも preload のクリック監視を動かす。
      nodeIntegrationInSubFrames: true,
    },
  });

  // ブラウザ起動は送信元を検証する IPC だけで受け付け、PDF の popup は拒否する。
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  // 外部ブラウザを開くのは preload が確認したリンク操作だけ。自動転送はここで止める。
  mainWindow.webContents.on("will-frame-navigate", (event) => {
    // Chromium は内蔵ビューアの子フレームへ PDF の stream URL を読み込む。
    const pdfNavigation =
      pdfPreviewGrants.isActive(event.url) ||
      (event.frame?.parent?.url === `${PDF_VIEWER_ORIGIN}/index.html` &&
        event.url.startsWith(`${PDF_VIEWER_ORIGIN}/`));
    if (
      event.isMainFrame ||
      (!pdfNavigation && (isPdfFrame(event.frame) || !isHtmlPreviewUrl(event.url)))
    ) {
      event.preventDefault();
    }
  });

  // 画面を読み込み直すと、それまでの grant を release する側 (renderer) がいなくなる。
  // Files のツリーの監視も、止める側がいなくなるのでここで止める。
  mainWindow.webContents.on("did-navigate", () => {
    htmlPreviewGrants.clear();
    pdfPreviewGrants.clear();
    files.stopWatching();
    live.unsubscribeAll();
  });

  const { webContents } = mainWindow;
  webContents.on("context-menu", (_event, params) => {
    showImageContextMenu(webContents, params);
  });

  mainWindow.on("page-title-updated", (event) => {
    event.preventDefault();
    mainWindow?.setTitle(windowTitle);
  });

  // 画面が急に消える・固まる系の後追い調査用。error center は main 側なので、
  // renderer が死んでもリロード後にエラーログから確認できる。
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    htmlPreviewGrants.clear();
    pdfPreviewGrants.clear();
    files.stopWatching();
    live.unsubscribeAll();
    recordAppError({
      code: "unknown",
      message: "The screen process crashed.",
      detail: `reason: ${details.reason}, exitCode: ${details.exitCode}`,
    });
  });
  mainWindow.on("unresponsive", () => {
    recordAppError({
      code: "unknown",
      message: "The screen became unresponsive.",
    });
  });

  await mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
}

// Electron は右クリックメニューを出さないので、画像の上でだけ「画像をコピー」を出す。
// copyImageAt はメインフレームの中で画像を探すので、preview iframe 内の画像は対象にしない。
function isMainFrameSender(event: IpcMainInvokeEvent): boolean {
  return (
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame
  );
}

async function refreshWorktreeWatcher(): Promise<void> {
  if (!worktreeWatcher) {
    return;
  }
  worktreeWatcher.setRepos(loadRepos().map((repo) => repo.repoPath));
}

async function stopApplicationServices(): Promise<void> {
  await planUsageMonitor.stopForShutdown();
  worktreeWatcher?.stop();
  try {
    await apiServer?.stop();
  } finally {
    apiServer = null;
    files.stopWatching();
    live.unsubscribeAll();
    github.stop();
    await sessions.stop();
  }
}

function registerIpcHandlers(): void {
  registerCommandHandlers(
    {
      ...worktreesHandlers(worktrees),
      ...sessionsHandlers(sessions),
      ...bookmarkHandlers(bookmarks),
      ...reviewHandlers({ reviewChanged: () => live.invalidate("review:gitState") }),
      ...filesHandlers(files),
      ...searchHandlers(codeSearch),
      ...previewHandlers(preview),
      ...githubHandlers(github),
      ...errorsHandlers,
      ...yuruUpdateHandlers(yuruUpdater),
      "live:subscribe": (subscriptionId, topic, params) =>
        live.subscribe(subscriptionId, topic, params),

      "live:unsubscribe": (subscriptionId) => live.unsubscribe(subscriptionId),
      "live:refresh": (subscriptionId) => live.refresh(subscriptionId),

      "shell:openExternal": (url: string) => {
        return openExternalUrl(url);
      },

      "contextMenu:filePath": async (worktreeId: string, filePath: string) => {
        const paths = await files.resolveFilePaths(worktreeId, filePath);
        if (!paths) {
          return;
        }
        showFilePathContextMenu(paths.absolutePath, paths.relativePath);
      },
    },
    isMainFrameSender,
  );

  registerMessageHandlers({
    "live:windowState": (_event, focused: boolean, visible: boolean, returned: boolean) => {
      live.updateWindow({ focused, visible }, returned);
    },

    "errors:reportRenderer": (_event, message: string, detail?: string) => {
      recordAppError({ code: "unknown", message, detail });
    },

    // この IPC は隔離された preload のリンク監視からだけ送る。HTML 側には公開しない。
    "htmlPreview:openExternal": (event, url: unknown) => {
      const frame = event.senderFrame;
      if (
        !mainWindow ||
        event.sender !== mainWindow.webContents ||
        !frame ||
        frame.parent !== mainWindow.webContents.mainFrame ||
        !htmlPreviewGrants.isActive(frame.url) ||
        typeof url !== "string" ||
        !URL.canParse(url)
      ) {
        return;
      }
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return;
      }
      void openExternalUrl(parsed.href).catch((error: unknown) => {
        recordAppError(toAppError(error));
      });
    },

    "pty:write": (_event, terminalRuntimeId: string, data: Uint8Array) => {
      sessions.ptyWrite(terminalRuntimeId, data);
    },

    "pty:resize": (_event, terminalRuntimeId: string, cols: number, rows: number) => {
      sessions.ptyResize(terminalRuntimeId, cols, rows);
    },
  });
}

app.whenReady().then(async () => {
  if (!app.isPackaged) {
    // Dev runs launch the stock Electron.app bundle, so the packaged .icns
    // never applies; set the Dock icon at runtime instead.
    app.dock?.setIcon(path.join(app.getAppPath(), "assets", "icon.png"));
  }
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
  });
  registerPreviewProtocols(htmlPreviewGrants, pdfPreviewGrants);
  configureBrowserRequests(pdfPreviewGrants);
  configureBrowserPermissions();
  try {
    await materializeYuruSkill({ sourceSkillPath: yuruSkillSourcePath });
  } catch (error) {
    const appError = toAppError(error);
    recordAppWarning({
      ...appError,
      message: "Yuru skill could not be installed.",
      detail: appError.message,
    });
  }
  // 壊れた repo を先に消しておくと、その repo の worktree list 失敗が
  // stale task worktree cleanup の skip として二重に警告されない。
  for (const removedRepo of await cleanupBrokenRepos()) {
    recordAppWarning({
      code: "git_failed",
      message: `Removed ${removedRepo.repoPath} from Yuru because it is no longer a Git repository.`,
    });
  }
  const cleanupResult = await cleanupStaleTaskWorktrees();
  for (const skippedRepo of cleanupResult.skippedRepos) {
    const appError = toAppError(skippedRepo.error);
    recordAppWarning({
      ...appError,
      message: `Skipped stale task worktree cleanup for ${skippedRepo.repoPath}.`,
      detail: appError.message,
    });
  }
  try {
    apiServer = await startApiServer({
      socketPath: apiSocketPath,
      handleRequest: createApiRequestHandler({
        createTaskWorktreeForRepoPath: (repoPath, branchName) =>
          worktrees.createForRepoPath(repoPath, branchName),
        createSessionForWorktreePath: (worktreePath, provider, initialPrompt, model) =>
          sessions.createSessionForWorktreePath(worktreePath, provider, initialPrompt, model),
      }),
      onError: recordAppError,
    });
  } catch (error) {
    const appError = toAppError(error);
    recordAppWarning({
      ...appError,
      message: "Yuru API could not start.",
      detail: appError.message,
    });
  }
  installApplicationMenu();
  await createWindow();

  worktreeWatcher = new WorktreeWatcher();
  worktreeWatcher.onChange(() => {
    void refreshWorktreeWatcher();
    sendRepoListChanged();
  });
  void refreshWorktreeWatcher();
  registerIpcHandlers();

  // iframe にフォーカスがある間に Yuru から離れたり戻ったりしても、renderer には知らせが来ない。
  app.on("browser-window-focus", () => {
    live.updateWindow({ focused: true }, false);
    github.start();
    planUsageMonitor.start();
  });
  app.on("browser-window-blur", () => {
    live.updateWindow({ focused: false }, false);
    github.stop();
    planUsageMonitor.stop();
  });
  // 起動時にすでにフォーカスされていると focus イベントが来ないことがあるため。
  if (mainWindow?.isFocused()) {
    github.start();
    planUsageMonitor.start();
  } else {
    // 非フォーカスで起動した場合、blur イベントは来ないので start() すると
    // 定期取得が止まらなくなる。provider の一覧は必要なので 1 回だけ取る。
    void planUsageMonitor.refreshOnce();
  }
});

app.on("before-quit", (event) => {
  if (servicesStopped) {
    return;
  }
  // 終了要求が重なっても、利用量取得の子プロセスと PTY の終了を待つ。
  event.preventDefault();
  servicesStopping ??= stopApplicationServices().then(() => {
    servicesStopped = true;
    app.quit();
  });
});

app.on("window-all-closed", () => {
  app.quit();
});
