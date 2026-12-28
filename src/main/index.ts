import { app, BrowserWindow, protocol } from "electron";
import type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
import path from "path";
import { Sessions, sessionsHandlers, sessionsChannels } from "./services/sessions/index.js";
import { APP_NAME, getWindowTitleForAppPath } from "./app-title.js";
import { installApplicationMenu } from "./application-menu.js";
import { showContextMenu } from "./context-menu.js";
import { onContextMenu } from "./infra/electron/context-menu.js";
import { registerIpcHandlers } from "./infra/electron/ipc.js";
import {
  denyBrowserPermissions,
  filterRequests,
  onFrameNavigate,
} from "./infra/electron/session.js";
import { Live } from "./infra/live.js";
import { stopChildProcesses } from "./infra/exec.js";
import { Bookmarks, bookmarkHandlers, bookmarkChannels } from "./services/bookmarks/index.js";
import { Changes, changesChannels } from "./services/changes/index.js";
import { Review, reviewHandlers, reviewChannels } from "./services/review/index.js";
import { Agents, agentsHandlers } from "./services/agents/index.js";
import { ExternalUrl, externalUrlHandlers } from "./services/external-url/index.js";
import { Repos, reposHandlers } from "./services/repos/index.js";
import { Worktrees, worktreesHandlers, worktreesChannels } from "./services/worktrees/index.js";
import { GitHub } from "./services/github/index.js";
import { Layout, layoutHandlers, layoutChannels } from "./services/layout/index.js";
import { Topics, topicsHandlers, topicsChannels } from "./services/topics/index.js";
import { WorktreeFiles, filesHandlers, filesChannels } from "./services/worktree-files/index.js";
import { CodeSearch, searchHandlers } from "./services/code-search/index.js";
import { CodeNavigation, codeNavigationHandlers } from "./services/code-navigation/index.js";
import {
  invokes,
  sends,
  channels,
  type EventName,
  type Events,
  type IpcHandlers,
  type ChannelTypes,
} from "../shared/ipc.js";
import { PlanUsage, planUsageChannels } from "./services/plan-usage/index.js";
import { RateLimit, rateLimitHandlers, rateLimitChannels } from "./services/rate-limit/index.js";
import { TerminalRuntimes, terminalRuntimesHandlers } from "./services/terminal-runtimes/index.js";
import {
  YuruUpdate,
  yuruUpdateHandlers,
  yuruUpdateChannels,
} from "./services/yuru-update/index.js";
import { Errors, errorsHandlers, errorsChannels } from "./services/errors/index.js";
import {
  HTML_PREVIEW_SCHEME,
  PDF_PREVIEW_SCHEME,
  Preview,
  previewHandlers,
  previewChannels,
} from "./services/preview/index.js";
import {
  createApiRequestHandler,
  getApiSocketPath,
  startApiServer,
  type ApiServer,
} from "./api/index.js";

delete process.env.GIT_TRACE2_EVENT;

let mainWindow: BrowserWindow | null = null;
let apiServer: ApiServer | null = null;
let servicesStopped = false;
let servicesStopping: Promise<void> | null = null;

const HIDE_WINDOW_FOR_E2E = process.env.YURU_E2E_HIDE_WINDOW === "1";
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
const gitHub = new GitHub({ errors });
const gitHubStatus = gitHub.getGitHubStatus();

const worktrees = new Worktrees(
  {
    notifyRepoListChanged: () => live.invalidate("worktrees:repoList"),
    pullRequestChanged: (worktreeId) => {
      void live.invalidate(
        "worktrees:pullRequest",
        (pullRequestWorktreeId) => pullRequestWorktreeId === worktreeId,
      );
      void live.invalidate("topics:pullRequests");
    },
  },
  { repos, gitHub, errors },
);

const worktreeFiles = new WorktreeFiles({ errors, worktrees });

const topics = new Topics(
  {
    topicsChanged: async () => {
      await Promise.all([
        live.invalidate("topics:state"),
        live.invalidate("topics:worktrees"),
        live.invalidate("topics:pullRequests"),
      ]);
    },
  },
  { repos, worktrees, worktreeFiles, errors },
);

const layout = new Layout();

const codeSearch = new CodeSearch({ errors, worktrees });

const codeNavigation = new CodeNavigation({ errors, worktrees });

const changes = new Changes({ errors, worktrees });

const preview = new Preview({ errors, externalUrl, worktrees, changes, gitHub });

const review = new Review(
  {
    reviewStateChanged: async (worktreeId) => {
      const isTarget = (watchedWorktreeId: string) => watchedWorktreeId === worktreeId;
      await Promise.all([
        live.invalidate("review:state", isTarget),
        live.invalidate("review:file", isTarget),
      ]);
    },
  },
  { changes, worktrees, errors },
);

const planUsage = new PlanUsage({ errors, agents });

const terminalRuntimes = new TerminalRuntimes(
  {
    ptyData: (terminalRuntimeId, data) => {
      sendToRenderer("terminalRuntimes:ptyData", terminalRuntimeId, data);
    },
    terminalRuntimeExited: (terminalRuntimeId) => {
      sendToRenderer("terminalRuntimes:exited", terminalRuntimeId);
    },
  },
  { agents, errors },
);

const sessions = new Sessions(
  {
    topicSessionsChanged: (topicId) =>
      live.invalidate("sessions:topicSessions", (watchedTopicId) => watchedTopicId === topicId),
    mainTerminalsChanged: (repoId) =>
      live.invalidate("sessions:mainTerminals", (watchedRepoId) => watchedRepoId === repoId),
  },
  {
    apiSocketPath,
    yuruCliPath,
  },
  { repos, worktrees, topics, agents, terminalRuntimes, errors },
);

const rateLimit = new RateLimit(
  {
    stopsChanged: () => {
      void live.invalidate("rateLimit:stop");
    },
  },
  { terminalRuntimes, planUsage, agents },
);

const bookmarks = new Bookmarks(
  {
    notifyChanged: (topicId) => {
      void live.invalidate("bookmarks", (watchedTopicId) => watchedTopicId === topicId);
    },
    notifyAllChanged: () => {
      void live.invalidate("bookmarks");
    },
  },
  { gitHub, errors, externalUrl, topics },
);

const yuruUpdate = new YuruUpdate(
  {
    runningApp: {
      platform: process.platform,
      packaged: app.isPackaged,
      appPath: app.getAppPath(),
    },
    cliPath: yuruCliPath,
    stateChanged: () => {
      void live.invalidate("yuruUpdate:state");
    },
    quit: () => {
      app.quit();
    },
  },
  { errors },
);

const live = new Live<ChannelTypes>(
  channels,
  {
    ...errorsChannels(errors),
    ...planUsageChannels(planUsage, { saveEnergy }),
    ...worktreesChannels(worktrees, { saveEnergy }),
    ...topicsChannels(topics),
    ...layoutChannels(layout),
    ...filesChannels(worktreeFiles),
    ...yuruUpdateChannels(yuruUpdate),
    ...bookmarkChannels(bookmarks),
    ...sessionsChannels(sessions),
    ...rateLimitChannels(rateLimit),
    ...changesChannels(changes, { saveEnergy }),
    ...reviewChannels(review),
    ...previewChannels(preview),
  },
  (subscriptionId, update) => {
    if (update.kind === "value") {
      sendToRenderer("live:value", subscriptionId, update.value);
    } else {
      sendToRenderer("live:failed", subscriptionId);
    }
  },
  { refreshOnReturn: saveEnergy },
  {
    recordError: (error) => errors.recordAppError(errors.formatAppError(error)),
    recordWarning: (error) => errors.recordAppWarning(errors.formatAppError(error)),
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
      nodeIntegrationInSubFrames: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  onFrameNavigate(mainWindow.webContents, (navigation) =>
    preview.shouldPreventFrameNavigation(navigation),
  );

  mainWindow.webContents.on("did-navigate", () => {
    preview.clearGrants();
    live.unsubscribeAll();
  });

  onContextMenu(mainWindow.webContents, showContextMenu);

  mainWindow.on("page-title-updated", (event) => {
    event.preventDefault();
    mainWindow?.setTitle(windowTitle);
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    preview.clearGrants();
    live.unsubscribeAll();
    errors.recordRendererGone(details.reason, details.exitCode);
  });
  mainWindow.on("unresponsive", () => {
    errors.recordWindowUnresponsive();
  });

  await mainWindow.loadFile(path.join(__dirname, "../renderer/index.html"));
}

function acceptsSender(name: string, event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    return false;
  }
  const frame = event.senderFrame;
  const { mainFrame } = mainWindow.webContents;
  if (name === "preview:openExternal") {
    return !!frame && frame.parent === mainFrame && preview.isActiveHtmlPreviewUrl(frame.url);
  }
  return frame === mainFrame;
}

const windowState = { focused: true, visible: true };
function updateWindowState(patch: Partial<typeof windowState>): void {
  Object.assign(windowState, patch);
  live.updateWindow(patch);
  if (windowState.visible && (!saveEnergy || windowState.focused)) {
    gitHubStatus.start();
  } else {
    gitHubStatus.stop();
  }
}

async function stopApplicationServices(): Promise<void> {
  planUsage.stopForShutdown();
  live.unsubscribeAll();
  gitHubStatus.stop();
  await Promise.all([codeNavigation.stopForShutdown(), stopChildProcesses()]);
  worktrees.stopWatching();
  try {
    await apiServer?.stop();
  } finally {
    apiServer = null;
    rateLimit.stopWatchingRateLimits();
    await terminalRuntimes.stopAllTerminalRuntimes();
    sessions.stopAllWorktreeAddWatchers();
  }
}

function ipcHandlers(): IpcHandlers {
  return {
    ...agentsHandlers(agents),
    ...reposHandlers(repos),
    ...worktreesHandlers(worktrees),
    ...topicsHandlers(topics),
    ...layoutHandlers(layout),
    ...sessionsHandlers(sessions),
    ...terminalRuntimesHandlers(terminalRuntimes),
    ...rateLimitHandlers(rateLimit),
    ...bookmarkHandlers(bookmarks),
    ...reviewHandlers(review),
    ...filesHandlers(worktreeFiles),
    ...searchHandlers(codeSearch),
    ...codeNavigationHandlers(codeNavigation),
    ...previewHandlers(preview),
    ...errorsHandlers(errors),
    ...yuruUpdateHandlers(yuruUpdate),
    ...externalUrlHandlers(externalUrl),
    "live:subscribe": (subscriptionId, channel, params) =>
      live.subscribe(subscriptionId, channel, params),
    "live:unsubscribe": (subscriptionId) => live.unsubscribe(subscriptionId),
    "window:reportVisibility": (visible) => {
      updateWindowState({ visible });
    },
  };
}

app.whenReady().then(async () => {
  if (!app.isPackaged) {
    app.dock?.setIcon(path.join(app.getAppPath(), "assets", "icon.png"));
  }
  app.setAboutPanelOptions({
    applicationName: APP_NAME,
    applicationVersion: app.getVersion(),
  });
  preview.registerProtocols();
  filterRequests((request) => preview.shouldCancelRequest(request));
  denyBrowserPermissions();
  try {
    await agents.installYuruSkill(yuruSkillSourcePath);
  } catch (error) {
    const appError = errors.formatAppError(error);
    errors.recordAppWarning({
      ...appError,
      message: "Yuru skill could not be installed.",
      detail: appError.message,
    });
  }
  for (const removedRepo of await repos.cleanupBroken()) {
    errors.recordAppWarning({
      code: "git_failed",
      message: `Removed ${removedRepo.repoPath} from Yuru because it is no longer a Git repository.`,
    });
  }
  topics.removeUnresolvedSessions();
  try {
    apiServer = await startApiServer({
      socketPath: apiSocketPath,
      handleRequest: createApiRequestHandler({
        "session.create": (args) =>
          sessions.createSessionFromApi({
            topicId: args.topicId ?? null,
            topicName: args.topicName,
            repoPath: args.repoPath ?? null,
            worktreePath: args.worktreePath ?? null,
            provider: args.provider,
            initialPrompt: args.prompt,
            model: args.model,
          }),
        "review.mark": (args) => review.markFilesReviewed(args),
        "review.unmark": (args) => review.unmarkFilesReviewed(args),
      }),
      onError: (error) => errors.recordAppError(errors.formatAppError(error)),
    });
  } catch (error) {
    const appError = errors.formatAppError(error);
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
    errors.recordAppError(errors.formatAppError(error)),
  );

  app.on("browser-window-focus", () => {
    updateWindowState({ focused: true });
  });
  app.on("browser-window-blur", () => {
    updateWindowState({ focused: false });
  });
  updateWindowState({ focused: Boolean(mainWindow?.isFocused()) });
});

app.on("before-quit", (event) => {
  if (servicesStopped) {
    return;
  }
  event.preventDefault();
  servicesStopping ??= stopApplicationServices().then(() => {
    servicesStopped = true;
    app.quit();
  });
});

app.on("window-all-closed", () => {
  app.quit();
});
