import { app, BrowserWindow, protocol } from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import path from "path";
import { Sessions, sessionsHandlers, sessionsTopics } from "./services/sessions/index.js";
import { APP_NAME, getWindowTitleForAppPath } from "./app-title.js";
import { installApplicationMenu } from "./application-menu.js";
import { showContextMenu } from "./context-menu.js";
import { onContextMenu } from "./infra/electron/context-menu.js";
import { registerIpcHandlers } from "./infra/electron/ipc.js";
import { denyBrowserPermissions, filterRequests, listFrameUrls } from "./infra/electron/session.js";
import { Live } from "./infra/live.js";
import { stopChildProcesses } from "./infra/exec.js";
import { Bookmarks, bookmarkHandlers, bookmarkTopics } from "./services/bookmarks/index.js";
import { toWorktreePath, toWorktreePathKey } from "./worktree-identity.js";
import { Changes, changesTopics } from "./services/changes/index.js";
import { Review, reviewHandlers, reviewTopics } from "./services/review/index.js";
import { Agents, agentsHandlers } from "./services/agents/index.js";
import { ExternalUrl, externalUrlHandlers } from "./services/external-url/index.js";
import { Repos, reposHandlers } from "./services/repos/index.js";
import { Worktrees, worktreesHandlers, worktreesTopics } from "./services/worktrees/index.js";
import { GitHub, githubHandlers } from "./services/github/index.js";
import { WorktreeFiles, filesHandlers, filesTopics } from "./services/worktree-files/index.js";
import { CodeSearch, searchHandlers } from "./services/code-search/index.js";
import {
  invokes,
  sends,
  topics,
  type EventName,
  type Events,
  type IpcHandlers,
  type TopicTypes,
} from "../shared/ipc.js";
import { PlanUsage, planUsageTopics } from "./services/plan-usage/index.js";
import { RateLimit, rateLimitHandlers, rateLimitTopics } from "./services/rate-limit/index.js";
import { YuruUpdate, yuruUpdateHandlers, yuruUpdateTopics } from "./services/yuru-update/index.js";
import { Errors, errorsHandlers, errorsTopics } from "./services/errors/index.js";
import {
  HTML_PREVIEW_SCHEME,
  PDF_PREVIEW_SCHEME,
  PDF_VIEWER_ORIGIN,
  Preview,
  previewHandlers,
  previewTopics,
} from "./services/preview/index.js";
import {
  createApiRequestHandler,
  getApiSocketPath,
  startApiServer,
  type ApiServer,
} from "./api/server.js";
import { materializeYuruSkill } from "./api/skill-materializer.js";

let mainWindow: BrowserWindow | null = null;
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

const errors = new Errors({
  noticesChanged: () => {
    void live.invalidate("errors");
  },
});

const externalUrl = new ExternalUrl();
const agents = new Agents({ errors });

const repos = new Repos({ repoListChanged: () => live.invalidate("worktrees:repoList") });
const gitHub = new GitHub({ errors, repos });
const gitHubStatus = gitHub.getGitHubStatus();

const worktrees = new Worktrees(
  {
    notifyRepoListChanged: () => live.invalidate("worktrees:repoList"),
    pullRequestChanged: (worktreeId) => {
      void live.invalidate(
        "worktrees:pullRequest",
        (pullRequestWorktreeId) => pullRequestWorktreeId === worktreeId,
      );
    },
  },
  { repos, gitHub, errors },
);

const worktreeFiles = new WorktreeFiles({ errors, repos, worktrees });
const codeSearch = new CodeSearch({ errors, worktrees });

const changes = new Changes({ errors, worktrees });

const preview = new Preview({ errors, externalUrl, worktrees, worktreeFiles, changes });
const htmlPreviewGrants = preview.getHtmlPreviewGrants();
const pdfPreviewGrants = preview.getPdfPreviewGrants();

const review = new Review(
  {
    reviewStateChanged: (worktreeId) =>
      live.invalidate("review:state", (watchedWorktreeId) => watchedWorktreeId === worktreeId),
  },
  { changes, worktrees, errors },
);

// プランの利用状況のポーリング。PR と同じくフォーカス中だけ動く。この結果が
// 「どの provider を出すか」も決めるので、起動直後にも 1 回走らせる。
const planUsage = new PlanUsage(
  {
    planUsageChanged: () => {
      void live.invalidate("planUsage:providers");
    },
  },
  { errors, agents },
);

const sessions = new Sessions(
  {
    ptyData: (terminalRuntimeId, data) => {
      sendToRenderer("sessions:ptyData", terminalRuntimeId, data);
    },
    terminalRuntimeExited: (terminalRuntimeId) => {
      sendToRenderer("sessions:terminalRuntimeExited", terminalRuntimeId);
    },
    // 提案する session の一覧は、対象 worktree の primary 除外や、他 worktree で動いている
    // 同じ session の実行状態・preview にも連動するので、どの worktree が変わっても読み直す。
    worktreeSessionsChanged: async (worktreeId) => {
      await Promise.all([
        live.invalidate(
          "sessions:worktreeSessions",
          (watchedWorktreeId) => watchedWorktreeId === worktreeId,
        ),
        live.invalidate("sessions:suggested"),
      ]);
    },
  },
  {
    apiSocketPath,
    yuruCliPath,
  },
  { repos, worktrees, agents, errors },
);

const rateLimit = new RateLimit(
  {
    stopsChanged: () => {
      void live.invalidate("rateLimit:stop");
    },
  },
  { sessions, planUsage, agents },
);

const bookmarks = new Bookmarks(
  {
    notifyChanged: (worktreePath) => {
      const worktreePathKey = toWorktreePathKey(worktreePath);
      void live.invalidate(
        "bookmarks",
        (worktreeId) => toWorktreePath(worktreeId) === worktreePathKey,
      );
    },
    notifyAllChanged: () => {
      void live.invalidate("bookmarks");
    },
  },
  { gitHub, errors, externalUrl, worktrees },
);

// 画面からの Yuru 自身の更新。更新できるのは、いま動いているのが差し替え対象の
// Yuru.app 自身のときだけ (開発版は unavailable になる)。
const yuruUpdate = new YuruUpdate(
  {
    runningApp: {
      platform: process.platform,
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
    },
    stateChanged: () => {
      void live.invalidate("yuruUpdate:state");
    },
    quit: () => {
      app.quit();
    },
  },
  { errors },
);

const live = new Live<TopicTypes>(
  topics,
  {
    ...errorsTopics(errors),
    ...planUsageTopics(planUsage),
    ...worktreesTopics(worktrees, { saveEnergy }),
    ...filesTopics(worktreeFiles),
    ...yuruUpdateTopics(yuruUpdate),
    ...bookmarkTopics(bookmarks),
    ...sessionsTopics(sessions),
    ...rateLimitTopics(rateLimit),
    ...changesTopics(changes, { saveEnergy }),
    ...reviewTopics(review),
    ...previewTopics(preview),
  },
  (subscriptionId, value) => sendToRenderer("live:value", subscriptionId, value),
  { refreshOnReturn: saveEnergy },
  {
    recordError: (error) => errors.recordAppError(errors.toAppError(error)),
    recordWarning: (error) => errors.recordAppWarning(errors.toAppError(error)),
  },
);

function sendToRenderer<K extends EventName>(name: K, ...args: Events[K]): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(name, ...args);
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
      (!pdfNavigation &&
        (preview.isPdfFrame(listFrameUrls(event.frame)) || !preview.isHtmlPreviewUrl(event.url)))
    ) {
      event.preventDefault();
    }
  });

  // 画面を読み込み直すと、grant を release する側と購読をやめる側 (renderer) がいなくなる。
  mainWindow.webContents.on("did-navigate", () => {
    htmlPreviewGrants.clear();
    pdfPreviewGrants.clear();
    live.unsubscribeAll();
  });

  onContextMenu(mainWindow.webContents, showContextMenu);

  mainWindow.on("page-title-updated", (event) => {
    event.preventDefault();
    mainWindow?.setTitle(windowTitle);
  });

  // 画面が急に消える・固まる系の後追い調査用。error center は main 側なので、
  // renderer が死んでもリロード後にエラーログから確認できる。
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    htmlPreviewGrants.clear();
    pdfPreviewGrants.clear();
    live.unsubscribeAll();
    errors.recordRendererGone(details.reason, details.exitCode);
  });
  mainWindow.on("unresponsive", () => {
    errors.recordWindowUnresponsive();
  });

  await mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
}

// IPC を受け付ける送り元。HTML プレビューのリンクは、許可を出した preview iframe から届く。
// それ以外は renderer のメインフレームからだけ受け付ける。
function acceptsSender(name: string, event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    return false;
  }
  const frame = event.senderFrame;
  const { mainFrame } = mainWindow.webContents;
  if (name === "preview:openExternal") {
    return !!frame && frame.parent === mainFrame && htmlPreviewGrants.isActive(frame.url);
  }
  return frame === mainFrame;
}

async function stopApplicationServices(): Promise<void> {
  // 使用量の取得を止めてから、実行や取得の途中で残った子プロセスを止める。
  planUsage.stopForShutdown();
  await stopChildProcesses();
  worktrees.stopWatching();
  try {
    await apiServer?.stop();
  } finally {
    apiServer = null;
    live.unsubscribeAll();
    gitHubStatus.stop();
    rateLimit.stop();
    await sessions.stop();
  }
}

function ipcHandlers(): IpcHandlers {
  return {
    ...agentsHandlers(agents),
    ...reposHandlers(repos),
    ...worktreesHandlers(worktrees),
    ...sessionsHandlers(sessions),
    ...rateLimitHandlers(rateLimit),
    ...bookmarkHandlers(bookmarks),
    ...reviewHandlers(review),
    ...filesHandlers(worktreeFiles),
    ...searchHandlers(codeSearch),
    ...previewHandlers(preview),
    ...githubHandlers(gitHub),
    ...errorsHandlers(errors),
    ...yuruUpdateHandlers(yuruUpdate),
    ...externalUrlHandlers(externalUrl),
    "live:subscribe": (subscriptionId, topic, params) =>
      live.subscribe(subscriptionId, topic, params),
    "live:unsubscribe": (subscriptionId) => live.unsubscribe(subscriptionId),
    "window:reportVisibility": (visible) => {
      live.updateWindow({ visible });
    },
  };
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
  preview.registerProtocols();
  // Electron はリクエストの判定を 1 つしか持てないので、使う service の判定をここでまとめる。
  filterRequests((request) => preview.shouldCancelRequest(request));
  // Yuru 本体はブラウザの権限を使わない。プレビューの HTML が権限を求めても、確認を出したり
  // 黙って許したりしない。
  denyBrowserPermissions();
  try {
    await materializeYuruSkill({ sourceSkillPath: yuruSkillSourcePath });
  } catch (error) {
    const appError = errors.toAppError(error);
    errors.recordAppWarning({
      ...appError,
      message: "Yuru skill could not be installed.",
      detail: appError.message,
    });
  }
  // 壊れた repo を先に消しておくと、その repo の worktree list 失敗が
  // stale task worktree cleanup の skip として二重に警告されない。消した repo の
  // primary session の記録は、続く sessions の掃除が消す。
  for (const removedRepo of await repos.cleanupBroken()) {
    errors.recordAppWarning({
      code: "git_failed",
      message: `Removed ${removedRepo.repoPath} from Yuru because it is no longer a Git repository.`,
    });
  }
  const cleanupResult = await sessions.cleanupStaleTaskWorktrees();
  for (const skippedRepo of cleanupResult.skippedRepos) {
    const appError = errors.toAppError(skippedRepo.error);
    errors.recordAppWarning({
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
      onError: (error) => errors.recordAppError(errors.toAppError(error)),
    });
  } catch (error) {
    const appError = errors.toAppError(error);
    errors.recordAppWarning({
      ...appError,
      message: "Yuru API could not start.",
      detail: appError.message,
    });
  }
  installApplicationMenu(!app.isPackaged);
  await createWindow();

  worktrees.startWatching();
  registerIpcHandlers({ invoke: invokes, send: sends }, ipcHandlers(), acceptsSender, (error) =>
    errors.recordAppError(errors.toAppError(error)),
  );

  // フォーカスは、ウィンドウのイベントだけで知る。renderer の focus / blur は、iframe に
  // フォーカスがある間に Yuru から離れたり戻ったりしても届かない。
  app.on("browser-window-focus", () => {
    live.updateWindow({ focused: true });
    gitHubStatus.start();
    planUsage.start();
  });
  app.on("browser-window-blur", () => {
    live.updateWindow({ focused: false });
    gitHubStatus.stop();
    planUsage.stop();
  });
  // 起動時にすでにフォーカスされていると focus イベントが来ないことがあるため。
  if (mainWindow?.isFocused()) {
    gitHubStatus.start();
    planUsage.start();
  } else {
    live.updateWindow({ focused: false });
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
