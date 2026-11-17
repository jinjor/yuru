import { app, BrowserWindow, clipboard, Menu, ipcMain, protocol, session, shell } from "electron";
import type {
  ContextMenuParams,
  IpcMainInvokeEvent,
  MenuItemConstructorOptions,
  WebContents,
} from "electron";
import fs from "fs";
import path from "path";
import { loadRepos } from "./repos/metadata.js";
import { cleanupBrokenRepos, cleanupStaleTaskWorktrees } from "./repos/maintenance.js";
import { WorktreeWatcher } from "./repos/watcher.js";
import { YuruService } from "./service.js";
import { APP_NAME, getWindowTitleForAppPath } from "./app-title.js";
import { recordAppError, recordAppWarning, setErrorNoticesListener } from "./errors/center.js";
import { toAppError } from "./errors/app-error.js";
import { PlanUsageMonitor, resolveCommandPaths, getAgent, agents } from "./agents/index.js";
import { YuruUpdater } from "./yuru-update/updater.js";
import { createYuruUpdateRunner } from "./yuru-update/runner.js";
import { canUpdateYuru } from "./yuru-update/can-update.js";
import type { AppErrorNotice } from "../shared/errors.js";
import type { YuruUpdateState } from "../shared/update.js";
import type { GitDiffScope } from "../shared/changes.js";
import type { WorktreeProcessRef, WorktreeDetail } from "../shared/worktrees.js";
import type { ProviderPlanUsage, RateLimitStop } from "../shared/usage.js";
import type { SessionProvider } from "../shared/sessions.js";
import {
  HTML_PREVIEW_CSP,
  HTML_PREVIEW_SCHEME,
  HtmlPreviewGrants,
} from "./preview/html-preview.js";
import { PDF_PREVIEW_SCHEME, PDF_VIEWER_ORIGIN, PdfPreviewGrants } from "./preview/pdf-preview.js";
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

const service = new YuruService(
  {
    fileTreeChanged: sendFileTreeChanged,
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
  stateChanged: sendYuruUpdateStateChanged,
  recordError: (error) => {
    recordAppError(error);
  },
  quit: () => {
    app.quit();
  },
});

function sendToRenderer(channel: string, ...args: unknown[]): void {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }
  mainWindow.webContents.send(channel, ...args);
}

function sendYuruUpdateStateChanged(state: YuruUpdateState): void {
  sendToRenderer("yuruUpdate:changed", state);
}

function sendFileTreeChanged(rootPath: string, relativePath: string): void {
  sendToRenderer("files:changed", rootPath, relativePath);
}

function sendPtyData(terminalRuntimeId: string, data: string): void {
  sendToRenderer("pty:data", terminalRuntimeId, data);
}

function sendTerminalRuntimeExited(terminalRuntimeId: string): void {
  sendToRenderer("terminalRuntime:exited", terminalRuntimeId);
}

function sendWorktreeDetailChanged(detail: WorktreeDetail): void {
  sendToRenderer("worktree:detailChanged", detail);
}

function sendBookmarksChanged(worktreeId: string): void {
  sendToRenderer("bookmarks:changed", worktreeId);
}

// renderer は push で受け取るが、購読を始める前に最初の tick が終わることも、
// 再読み込みで購読し直すこともある。取りこぼすと provider の一覧ごと空になり
// セッションを開始できなくなるので、最後の結果を持っておいて初期表示に配る。
let latestPlanUsages: ProviderPlanUsage[] = [];
let latestRateLimitStops: RateLimitStop[] = [];

function sendRateLimitStopsChanged(stops: RateLimitStop[]): void {
  latestRateLimitStops = stops;
  sendToRenderer("rateLimitStops:changed", stops);
}

function sendProviderPlanUsageChanged(usages: ProviderPlanUsage[]): void {
  latestPlanUsages = usages;
  void service.refreshRateLimitStops(usages);
  sendToRenderer("providerPlanUsage:changed", usages);
}

function sendRepoListChanged(): void {
  sendToRenderer("repos:changed");
}

function sendErrorNoticesChanged(notices: AppErrorNotice[]): void {
  sendToRenderer("errors:changed", notices);
}

function addWorktreeWatcherRepo(repoPath: string): void {
  worktreeWatcher?.addRepo(repoPath);
}

function installApplicationMenu(): void {
  const isMac = process.platform === "darwin";
  const isDev = !app.isPackaged;
  const macAppExtras: MenuItemConstructorOptions[] = isMac
    ? [{ role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }]
    : [];
  const template: MenuItemConstructorOptions[] = [
    {
      label: APP_NAME,
      submenu: [
        { role: "about", label: `About ${APP_NAME}` },
        { type: "separator" },
        { label: "Settings...", enabled: false },
        { type: "separator" },
        ...macAppExtras,
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        ...(isDev
          ? ([
              { type: "separator" },
              { role: "toggleDevTools" },
            ] satisfies MenuItemConstructorOptions[])
          : []),
      ],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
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
    service.stopFileWatch();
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
    service.stopFileWatch();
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
function showImageContextMenu(webContents: WebContents, params: ContextMenuParams): void {
  if (params.mediaType !== "image" || params.frame !== webContents.mainFrame) {
    return;
  }
  Menu.buildFromTemplate([
    { label: "Copy Image", click: () => webContents.copyImageAt(params.x, params.y) },
  ]).popup();
}

// 右ペインのファイル名の右クリック。相対パスと絶対パスのコピーと、OS のファイルマネージャーでの表示を出す。
// worktree 外のファイルには相対パスが無い (relativePath が null) ので、そのコピーを出さない。
// Changes の削除済みファイルのように実体がないパスは表示できないので、その項目を無効にする。
function showFilePathContextMenu(absolutePath: string, relativePath: string | null): void {
  const copyRelativePath: MenuItemConstructorOptions[] =
    relativePath === null
      ? []
      : [{ label: "Copy Relative Path", click: () => clipboard.writeText(relativePath) }];
  Menu.buildFromTemplate([
    ...copyRelativePath,
    { label: "Copy Absolute Path", click: () => clipboard.writeText(absolutePath) },
    { type: "separator" },
    {
      label: revealInFileManagerLabel(),
      enabled: fs.existsSync(absolutePath),
      click: () => shell.showItemInFolder(absolutePath),
    },
  ]).popup();
}

// VS Code と同じく、OS ごとのファイルマネージャーの呼び名に合わせる。
function revealInFileManagerLabel(): string {
  switch (process.platform) {
    case "darwin":
      return "Reveal in Finder";
    case "win32":
      return "Reveal in File Explorer";
    default:
      return "Open Containing Folder";
  }
}

function isHtmlPreviewUrl(url: string): boolean {
  try {
    return new URL(url).protocol === `${HTML_PREVIEW_SCHEME}:`;
  } catch {
    return false;
  }
}

function isMainFrameSender(event: IpcMainInvokeEvent): boolean {
  return (
    !!mainWindow &&
    !mainWindow.isDestroyed() &&
    event.sender === mainWindow.webContents &&
    event.senderFrame === mainWindow.webContents.mainFrame
  );
}

function isPdfFrame(frame: Electron.WebFrameMain | null | undefined): boolean {
  for (let current = frame; current; current = current.parent) {
    if (
      current.url.startsWith(`${PDF_PREVIEW_SCHEME}:`) ||
      current.url.startsWith(`${PDF_VIEWER_ORIGIN}/`)
    ) {
      return true;
    }
  }
  return false;
}

function registerPdfPreviewProtocol(): void {
  protocol.handle(PDF_PREVIEW_SCHEME, (request) =>
    pdfPreviewGrants.respond(request.url, request.method),
  );
}

function registerHtmlPreviewProtocol(): void {
  protocol.handle(HTML_PREVIEW_SCHEME, async (request) => {
    try {
      const response = await htmlPreviewGrants.respond(request.url, request.method);
      return new Response(new Uint8Array(response.body), {
        headers: response.headers,
        status: response.status,
      });
    } catch (error) {
      recordAppError(toAppError(error));
      return new Response("HTML preview failed", {
        headers: {
          "Content-Security-Policy": HTML_PREVIEW_CSP,
          "Content-Type": "text/plain; charset=utf-8",
          "X-Content-Type-Options": "nosniff",
        },
        status: 500,
      });
    }
  });
}

function configureBrowserRequests(): void {
  // 同じ Session の onBeforeRequest は最後のリスナーだけが有効になる。
  // 登録はここに集約し、通信ルールは shouldCancelRequest でまとめて判定する。
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: shouldCancelRequest(details) });
  });
}

function shouldCancelRequest(details: Electron.OnBeforeRequestListenerDetails): boolean {
  const fromPdf =
    isPdfFrame(details.frame) ||
    details.initiatorOrigin?.startsWith(`${PDF_PREVIEW_SCHEME}:`) ||
    details.initiatorOrigin === PDF_VIEWER_ORIGIN;
  if (fromPdf) {
    // 内蔵ビューアのリソースと有効な PDF 以外は読ませない。HTTP / file / 別 preview も拒否する。
    const allowed =
      pdfPreviewGrants.isActive(details.url) ||
      details.url.startsWith(`${PDF_VIEWER_ORIGIN}/`) ||
      details.url.startsWith("chrome://resources/");
    return !allowed;
  }
  return false;
}

function configureBrowserPermissions(): void {
  // Yuru 本体は browser permission API を使わない。preview の HTML が権限を要求しても
  // prompt を出したり暗黙に許可したりしない。
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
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
    await service.stop();
  }
}

// service は失敗を Result で返すルールだが、ルール外の例外が投げられた場合も
// error center に記録してから投げ直し、エラーログで気づけるようにする。
function handleIpc<Args extends unknown[]>(
  channel: string,
  handler: (event: IpcMainInvokeEvent, ...args: Args) => unknown,
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    try {
      return await handler(event, ...(args as Args));
    } catch (error) {
      recordAppError(toAppError(error));
      throw error;
    }
  });
}

function registerIpcHandlers(): void {
  handleIpc("metadata:listRepos", () => service.getRepos());

  handleIpc("worktree:detail", (_event, worktreeId: string) =>
    service.getWorktreeDetail(worktreeId),
  );

  handleIpc("worktreeSession:listSuggested", (_event, worktreeId: string) =>
    service.getSuggestedSessions(worktreeId),
  );

  handleIpc("worktreeSession:hasWorking", () => service.hasWorkingSession());

  handleIpc("repos:reorder", (_event, repoIds: string[]) => {
    service.reorderRepos(repoIds);
  });

  handleIpc("worktrees:reorder", (_event, repoId: string, worktreePaths: string[]) => {
    return service.reorderTaskWorktrees(repoId, worktreePaths);
  });

  handleIpc("pty:attach", (_event, terminalRuntimeId: string) => {
    return service.attachPty(terminalRuntimeId);
  });

  handleIpc("pty:ready", (_event, terminalRuntimeId: string) => {
    const pendingChunk = service.readyPty(terminalRuntimeId);
    if (pendingChunk) {
      sendPtyData(terminalRuntimeId, pendingChunk);
    }
  });

  handleIpc("pty:detach", (_event, terminalRuntimeId: string) => {
    service.detachPty(terminalRuntimeId);
  });

  handleIpc("providerPlanUsage:list", () => latestPlanUsages);
  handleIpc("rateLimitStops:list", () => latestRateLimitStops);
  handleIpc(
    "rateLimitStops:setContinue",
    (_event, terminalRuntimeId: string, continueWhenReset: boolean) => {
      service.setContinueWhenRateLimitResets(terminalRuntimeId, continueWhenReset);
    },
  );
  handleIpc("yuruUpdate:getState", () => yuruUpdater.getState());

  handleIpc("yuruUpdate:start", () => yuruUpdater.start());

  handleIpc("yuruUpdate:restart", () => yuruUpdater.restart());

  handleIpc("errors:list", () => service.getErrors());

  handleIpc("errors:dismiss", (_event, id: string) => {
    service.dismissError(id);
  });

  handleIpc("errors:clear", () => {
    service.clearErrors();
  });

  ipcMain.on("errors:reportRenderer", (_event, message: string, detail?: string) => {
    recordAppError({ code: "unknown", message, detail });
  });

  handleIpc(
    "worktreeSession:resumePrimary",
    (_event, worktreeId: string, agentSessionKey: string) => {
      return service.resumePrimarySession(worktreeId, agentSessionKey);
    },
  );

  handleIpc(
    "worktreeSession:resumeSuggested",
    (_event, worktreeId: string, agentSessionKey: string) => {
      return service.resumeSuggestedSession(worktreeId, agentSessionKey);
    },
  );

  handleIpc(
    "worktreeSession:reorderPrimary",
    (_event, worktreeId: string, agentSessionKeys: string[]) => {
      return service.reorderPrimarySessions(worktreeId, agentSessionKeys);
    },
  );

  handleIpc(
    "worktreeSession:detachPrimary",
    (_event, worktreeId: string, agentSessionKey: string) => {
      return service.detachPrimarySession(worktreeId, agentSessionKey);
    },
  );

  handleIpc("worktreeSession:create", (_event, worktreeId: string, provider: SessionProvider) => {
    return service.createSessionForWorktree(worktreeId, provider);
  });

  handleIpc("worktreeTerminal:open", (_event, worktreeId: string) => {
    return service.openWorktreeTerminal(worktreeId);
  });

  handleIpc("terminalRuntime:kill", (_event, terminalRuntimeId: string) => {
    return service.killTerminalRuntime(terminalRuntimeId);
  });

  handleIpc("worktree:create", (_event, repoPath: string, branchName: string) => {
    return service.createTaskWorktree(repoPath, branchName);
  });

  handleIpc("worktree:createFromRemoteBranch", (_event, repoPath: string, branchName: string) => {
    return service.createTaskWorktreeFromRemoteBranch(repoPath, branchName);
  });

  handleIpc(
    "worktree:prepareRemoval",
    (_event, worktreeId: string, force: boolean, processesToStop?: WorktreeProcessRef[]) => {
      return service.prepareWorktreeRemoval(worktreeId, force, processesToStop);
    },
  );
  handleIpc("worktree:executeRemoval", (_event, worktreeId: string, force: boolean) => {
    return service.executeWorktreeRemoval(worktreeId, force);
  });

  handleIpc("shell:openExternal", (event, url: string) => {
    if (!isMainFrameSender(event)) {
      throw new Error("External URLs can only be opened by the main frame.");
    }
    return service.openExternal(url);
  });

  handleIpc("contextMenu:filePath", async (event, worktreeId: string, filePath: string) => {
    if (!isMainFrameSender(event)) {
      return;
    }
    const paths = await service.resolveFilePaths(worktreeId, filePath);
    if (!paths) {
      return;
    }
    showFilePathContextMenu(paths.absolutePath, paths.relativePath);
  });

  handleIpc("bookmarks:list", (_event, worktreeId: string) => {
    return service.getBookmarks(worktreeId);
  });
  handleIpc("bookmarks:add", (_event, worktreeId: string, url: string) => {
    return service.addBookmark(worktreeId, url);
  });

  handleIpc("bookmarks:addImage", (_event, worktreeId: string, dataUrl: string) => {
    return service.addImageBookmark(worktreeId, dataUrl);
  });

  handleIpc("bookmarks:remove", (_event, worktreeId: string, url: string) => {
    return service.removeBookmark(worktreeId, url);
  });

  handleIpc("bookmarks:rename", (_event, worktreeId: string, url: string, title: string) => {
    return service.renameBookmark(worktreeId, url, title);
  });

  handleIpc("git:pathStates", (_event, worktreeId: string) => {
    return service.getGitPathStates(worktreeId);
  });

  handleIpc("git:reviewState", (_event, worktreeId: string) => {
    return service.getReviewState(worktreeId);
  });

  handleIpc("git:headSha", (_event, worktreeId: string) => {
    return service.getGitHeadSha(worktreeId);
  });

  handleIpc(
    "git:setFileReviewed",
    (
      _event,
      worktreeId: string,
      filePath: string,
      scope: GitDiffScope | undefined,
      reviewed: boolean,
    ) => {
      return service.setFileReviewed(worktreeId, filePath, scope, reviewed);
    },
  );

  handleIpc(
    "git:diffDocument",
    (_event, worktreeId: string, filePath: string, scope?: GitDiffScope) => {
      return service.getGitDiffDocument(worktreeId, filePath, scope);
    },
  );

  handleIpc("git:blame", (_event, worktreeId: string, filePath: string, scope?: GitDiffScope) => {
    return service.getGitBlame(worktreeId, filePath, scope);
  });

  handleIpc("git:commitMessage", (_event, worktreeId: string, oid: string) => {
    return service.getGitCommitMessage(worktreeId, oid);
  });

  handleIpc("github:commitPullRequests", (_event, worktreeId: string, oid: string) => {
    return service.getCommitPullRequests(worktreeId, oid);
  });

  handleIpc(
    "git:previewDiffDocument",
    (_event, worktreeId: string, filePath: string, scope?: GitDiffScope) => {
      return service.getPreviewDiffDocument(worktreeId, filePath, scope);
    },
  );

  handleIpc(
    "htmlPreview:create",
    async (event, worktreeId: string, filePath: string, content: string) => {
      if (!isMainFrameSender(event)) {
        throw new Error("HTML preview grants are only available to the main frame.");
      }
      const target = await service.resolveHtmlPreviewEntry(worktreeId, filePath);
      if (!target.ok) {
        return target;
      }
      const grant = await htmlPreviewGrants.create(target.data.root, target.data.path, content);
      return { ok: true, data: grant } as const;
    },
  );

  handleIpc("htmlPreview:release", (event, grantId: string) => {
    if (!isMainFrameSender(event)) {
      throw new Error("HTML preview grants are only available to the main frame.");
    }
    htmlPreviewGrants.release(grantId);
  });

  handleIpc(
    "pdfPreview:create",
    async (event, worktreeId: string, filePath: string, scope?: GitDiffScope) => {
      if (!isMainFrameSender(event)) {
        throw new Error("PDF preview grants are only available to the main frame.");
      }
      // PDF のビューアに渡すのは .pdf のファイルだけ。
      if (path.extname(filePath).toLowerCase() !== ".pdf") {
        return { ok: true, data: { kind: "unavailable" } } as const;
      }
      const result = await service.getPreviewDiffDocument(worktreeId, filePath, scope);
      if (!result.ok) {
        return result;
      }
      const source = result.data?.current ?? result.data?.original;
      const outcome = source
        ? await pdfPreviewGrants.create(source.absolutePath)
        : ({ kind: "unavailable" } as const);
      return { ok: true, data: outcome } as const;
    },
  );

  handleIpc("pdfPreview:release", (event, grantId: string) => {
    if (!isMainFrameSender(event)) {
      throw new Error("PDF preview grants are only available to the main frame.");
    }
    pdfPreviewGrants.release(grantId);
  });

  // この IPC は隔離された preload のリンク監視からだけ送る。HTML 側には公開しない。
  ipcMain.on("htmlPreview:openExternal", (event, url: unknown) => {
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
    void service.openExternal(parsed.href).catch((error: unknown) => {
      recordAppError(toAppError(error));
    });
  });

  handleIpc("files:list", (_event, rootPath: string, relativePath: string) => {
    return service.listFiles(rootPath, relativePath);
  });

  handleIpc("files:listAll", (_event, worktreeId: string) => {
    return service.listAllFiles(worktreeId);
  });

  handleIpc("files:listRecent", (_event, worktreeId: string) => {
    return service.listRecentFiles(worktreeId);
  });

  handleIpc("files:recordRecent", (_event, worktreeId: string, filePath: string) => {
    return service.recordRecentFile(worktreeId, filePath);
  });

  handleIpc("files:resolvePathTarget", (_event, worktreeId: string, targetPath: string) => {
    return service.resolvePathTarget(worktreeId, targetPath);
  });

  handleIpc("files:readWorktree", (_event, worktreeId: string, filePath: string) => {
    return service.readWorktreeFile(worktreeId, filePath);
  });

  handleIpc("files:write", (_event, worktreeId: string, filePath: string, content: string) => {
    return service.writeFile(worktreeId, filePath, content);
  });

  handleIpc("files:syncWatchTargets", (_event, rootPath: string, relativePaths: string[]) => {
    service.syncFileWatchTargets(rootPath, relativePaths);
  });

  handleIpc("search:code", (_event, worktreeId: string, query: string) => {
    return service.searchCode(worktreeId, query);
  });

  handleIpc("search:cancelCode", (_event, worktreeId: string) => {
    service.cancelCodeSearch(worktreeId);
  });

  ipcMain.on("pty:write", (_event, terminalRuntimeId: string, data: Uint8Array) => {
    service.ptyWrite(terminalRuntimeId, data);
  });

  ipcMain.on("pty:resize", (_event, terminalRuntimeId: string, cols: number, rows: number) => {
    service.ptyResize(terminalRuntimeId, cols, rows);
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
  registerHtmlPreviewProtocol();
  registerPdfPreviewProtocol();
  configureBrowserRequests();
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
      handleRequest: createApiRequestHandler(service),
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

  app.on("browser-window-focus", () => {
    service.startGitHubStatusPolling();
    planUsageMonitor.start();
  });
  app.on("browser-window-blur", () => {
    service.stopGitHubStatusPolling();
    planUsageMonitor.stop();
  });
  // 起動時にすでにフォーカスされていると focus イベントが来ないことがあるため。
  if (mainWindow?.isFocused()) {
    service.startGitHubStatusPolling();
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
