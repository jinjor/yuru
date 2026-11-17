import { contextBridge, ipcRenderer } from "electron";
import type { ElectronAPI } from "../shared/ipc.js";
import type { AppErrorNotice } from "../shared/errors.js";
import type { YuruUpdateState } from "../shared/update.js";
import type { GitDiffScope } from "../shared/changes.js";
import type { WorktreeProcessRef, WorktreeDetail } from "../shared/worktrees.js";
import type { ProviderPlanUsage, RateLimitStop } from "../shared/usage.js";
import type { SessionProvider } from "../shared/sessions.js";

const electronAPI: ElectronAPI = {
  getRepos: () => ipcRenderer.invoke("metadata:listRepos"),
  getWorktreeDetail: (worktreeId: string) => ipcRenderer.invoke("worktree:detail", worktreeId),
  getSuggestedSessions: (worktreeId: string) =>
    ipcRenderer.invoke("worktreeSession:listSuggested", worktreeId),
  hasWorkingSession: () => ipcRenderer.invoke("worktreeSession:hasWorking"),
  reorderRepos: (repoIds: string[]) => ipcRenderer.invoke("repos:reorder", repoIds),
  reorderWorktrees: (repoId: string, worktreePaths: string[]) =>
    ipcRenderer.invoke("worktrees:reorder", repoId, worktreePaths),
  reorderPrimarySessions: (worktreeId: string, agentSessionKeys: string[]) =>
    ipcRenderer.invoke("worktreeSession:reorderPrimary", worktreeId, agentSessionKeys),
  getProviderPlanUsage: () => ipcRenderer.invoke("providerPlanUsage:list"),
  getRateLimitStops: () => ipcRenderer.invoke("rateLimitStops:list"),
  setContinueWhenRateLimitResets: (terminalRuntimeId, continueWhenReset) =>
    ipcRenderer.invoke("rateLimitStops:setContinue", terminalRuntimeId, continueWhenReset),
  getYuruUpdateState: () => ipcRenderer.invoke("yuruUpdate:getState"),
  startYuruUpdate: () => ipcRenderer.invoke("yuruUpdate:start"),
  restartForYuruUpdate: () => ipcRenderer.invoke("yuruUpdate:restart"),
  getErrors: () => ipcRenderer.invoke("errors:list"),
  dismissError: (id: string) => ipcRenderer.invoke("errors:dismiss", id),
  clearErrors: () => ipcRenderer.invoke("errors:clear"),
  reportRendererError: (message: string, detail?: string) =>
    ipcRenderer.send("errors:reportRenderer", message, detail),
  resumePrimarySession: (worktreeId: string, agentSessionKey: string) =>
    ipcRenderer.invoke("worktreeSession:resumePrimary", worktreeId, agentSessionKey),
  resumeSuggestedSession: (worktreeId: string, agentSessionKey: string) =>
    ipcRenderer.invoke("worktreeSession:resumeSuggested", worktreeId, agentSessionKey),
  detachPrimarySession: (worktreeId: string, agentSessionKey: string) =>
    ipcRenderer.invoke("worktreeSession:detachPrimary", worktreeId, agentSessionKey),
  createSessionForWorktree: (worktreeId: string, provider: SessionProvider) =>
    ipcRenderer.invoke("worktreeSession:create", worktreeId, provider),
  openWorktreeTerminal: (worktreeId: string) =>
    ipcRenderer.invoke("worktreeTerminal:open", worktreeId),
  killTerminalRuntime: (terminalRuntimeId: string) =>
    ipcRenderer.invoke("terminalRuntime:kill", terminalRuntimeId),
  createTaskWorktree: (repoPath: string, branchName: string) =>
    ipcRenderer.invoke("worktree:create", repoPath, branchName),
  createTaskWorktreeFromRemoteBranch: (repoPath: string, branchName: string) =>
    ipcRenderer.invoke("worktree:createFromRemoteBranch", repoPath, branchName),
  prepareWorktreeRemoval: (
    worktreeId: string,
    force: boolean,
    processesToStop?: WorktreeProcessRef[],
  ) => ipcRenderer.invoke("worktree:prepareRemoval", worktreeId, force, processesToStop),
  executeWorktreeRemoval: (worktreeId: string, force: boolean) =>
    ipcRenderer.invoke("worktree:executeRemoval", worktreeId, force),
  openExternal: (url: string) => ipcRenderer.invoke("shell:openExternal", url),
  showFilePathContextMenu: (worktreeId: string, filePath: string) =>
    ipcRenderer.invoke("contextMenu:filePath", worktreeId, filePath),
  getGitPathStates: (worktreeId: string) => ipcRenderer.invoke("git:pathStates", worktreeId),
  getReviewState: (worktreeId: string) => ipcRenderer.invoke("git:reviewState", worktreeId),
  getGitHeadSha: (worktreeId: string) => ipcRenderer.invoke("git:headSha", worktreeId),
  setFileReviewed: (
    worktreeId: string,
    path: string,
    scope: GitDiffScope | undefined,
    reviewed: boolean,
  ) => ipcRenderer.invoke("git:setFileReviewed", worktreeId, path, scope, reviewed),
  getGitDiffDocument: (worktreeId: string, filePath: string, scope?: GitDiffScope) =>
    ipcRenderer.invoke("git:diffDocument", worktreeId, filePath, scope),
  getGitBlame: (worktreeId: string, filePath: string, scope?: GitDiffScope) =>
    ipcRenderer.invoke("git:blame", worktreeId, filePath, scope),
  getGitCommitMessage: (worktreeId: string, oid: string) =>
    ipcRenderer.invoke("git:commitMessage", worktreeId, oid),
  getCommitPullRequests: (worktreeId: string, oid: string) =>
    ipcRenderer.invoke("github:commitPullRequests", worktreeId, oid),
  getPreviewDiffDocument: (worktreeId: string, filePath: string, scope?: GitDiffScope) =>
    ipcRenderer.invoke("git:previewDiffDocument", worktreeId, filePath, scope),
  createHtmlPreview: (worktreeId: string, filePath: string, content: string) =>
    ipcRenderer.invoke("htmlPreview:create", worktreeId, filePath, content),
  releaseHtmlPreview: (grantId: string) => ipcRenderer.invoke("htmlPreview:release", grantId),
  createPdfPreview: (worktreeId, filePath, scope) =>
    ipcRenderer.invoke("pdfPreview:create", worktreeId, filePath, scope),
  releasePdfPreview: (grantId: string) => ipcRenderer.invoke("pdfPreview:release", grantId),
  listFiles: (rootPath: string, relativePath: string) =>
    ipcRenderer.invoke("files:list", rootPath, relativePath),
  listAllFiles: (worktreeId: string) => ipcRenderer.invoke("files:listAll", worktreeId),
  listRecentFiles: (worktreeId: string) => ipcRenderer.invoke("files:listRecent", worktreeId),
  recordRecentFile: (worktreeId: string, filePath: string) =>
    ipcRenderer.invoke("files:recordRecent", worktreeId, filePath),
  resolvePathTarget: (worktreeId: string, targetPath: string) =>
    ipcRenderer.invoke("files:resolvePathTarget", worktreeId, targetPath),
  readWorktreeFile: (worktreeId: string, filePath: string) =>
    ipcRenderer.invoke("files:readWorktree", worktreeId, filePath),
  writeFile: (worktreeId: string, filePath: string, content: string) =>
    ipcRenderer.invoke("files:write", worktreeId, filePath, content),
  syncFileWatchTargets: (rootPath: string, relativePaths: string[]) =>
    ipcRenderer.invoke("files:syncWatchTargets", rootPath, relativePaths),
  searchCode: (worktreeId: string, query: string) =>
    ipcRenderer.invoke("search:code", worktreeId, query),
  cancelCodeSearch: (worktreeId: string) => ipcRenderer.invoke("search:cancelCode", worktreeId),
  getBookmarks: (worktreeId: string) => ipcRenderer.invoke("bookmarks:list", worktreeId),
  addBookmark: (worktreeId: string, url: string) =>
    ipcRenderer.invoke("bookmarks:add", worktreeId, url),
  addImageBookmark: (worktreeId: string, dataUrl: string) =>
    ipcRenderer.invoke("bookmarks:addImage", worktreeId, dataUrl),
  removeBookmark: (worktreeId: string, url: string) =>
    ipcRenderer.invoke("bookmarks:remove", worktreeId, url),
  renameBookmark: (worktreeId: string, url: string, title: string) =>
    ipcRenderer.invoke("bookmarks:rename", worktreeId, url, title),
  onYuruUpdateStateChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, state: YuruUpdateState) => callback(state);
    ipcRenderer.on("yuruUpdate:changed", listener);
    return () => {
      ipcRenderer.removeListener("yuruUpdate:changed", listener);
    };
  },
  onErrorNoticesChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, notices: AppErrorNotice[]) =>
      callback(notices);
    ipcRenderer.on("errors:changed", listener);
    return () => {
      ipcRenderer.removeListener("errors:changed", listener);
    };
  },
  onRepoListChanged: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("repos:changed", listener);
    return () => {
      ipcRenderer.removeListener("repos:changed", listener);
    };
  },
  onTerminalRuntimeExited: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, terminalRuntimeId: string) =>
      callback(terminalRuntimeId);
    ipcRenderer.on("terminalRuntime:exited", listener);
    return () => {
      ipcRenderer.removeListener("terminalRuntime:exited", listener);
    };
  },
  onWorktreeDetailChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, detail: WorktreeDetail) =>
      callback(detail);
    ipcRenderer.on("worktree:detailChanged", listener);
    return () => {
      ipcRenderer.removeListener("worktree:detailChanged", listener);
    };
  },
  onProviderPlanUsageChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, usages: ProviderPlanUsage[]) =>
      callback(usages);
    ipcRenderer.on("providerPlanUsage:changed", listener);
    return () => {
      ipcRenderer.removeListener("providerPlanUsage:changed", listener);
    };
  },
  onRateLimitStopsChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, stops: RateLimitStop[]) => callback(stops);
    ipcRenderer.on("rateLimitStops:changed", listener);
    return () => {
      ipcRenderer.removeListener("rateLimitStops:changed", listener);
    };
  },
  onFileTreeChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, rootPath: string, relativePath: string) =>
      callback(rootPath, relativePath);
    ipcRenderer.on("files:changed", listener);
    return () => {
      ipcRenderer.removeListener("files:changed", listener);
    };
  },
  onBookmarksChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, worktreeId: string) =>
      callback(worktreeId);
    ipcRenderer.on("bookmarks:changed", listener);
    return () => {
      ipcRenderer.removeListener("bookmarks:changed", listener);
    };
  },
  attachPty: (terminalRuntimeId: string) => ipcRenderer.invoke("pty:attach", terminalRuntimeId),
  readyPty: (terminalRuntimeId: string) => ipcRenderer.invoke("pty:ready", terminalRuntimeId),
  detachPty: (terminalRuntimeId: string) => ipcRenderer.invoke("pty:detach", terminalRuntimeId),
  ptyWrite: (terminalRuntimeId: string, data: Uint8Array) =>
    ipcRenderer.send("pty:write", terminalRuntimeId, data),
  ptyResize: (terminalRuntimeId: string, cols: number, rows: number) =>
    ipcRenderer.send("pty:resize", terminalRuntimeId, cols, rows),
  onPtyData: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, terminalRuntimeId: string, data: string) =>
      callback(terminalRuntimeId, data);
    ipcRenderer.on("pty:data", listener);
    return () => {
      ipcRenderer.removeListener("pty:data", listener);
    };
  },
};

// iframe ではリンク操作だけを監視し、filesystem や PTY の API は本体にだけ公開する。
if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("electronAPI", electronAPI);
  // YURU_SAVE_ENERGY=0 で起動したときだけ polling を従来の固定間隔に戻すスイッチ。
  // 省エネ方針で画面の鮮度がどう変わるか比較できるようにするためのもの。
  contextBridge.exposeInMainWorld("__yuruSaveEnergy", process.env.YURU_SAVE_ENERGY !== "0");
} else if (window.location.protocol === "yuru-preview:") {
  // preload の隔離された context で検証する。HTML からの click() / dispatchEvent() は
  // isTrusted=false なので受け付けず、URL を送る API も HTML 側には公開しない。
  const handleLink = (event: MouseEvent): void => {
    if (!event.isTrusted || (event.type === "click" ? event.button !== 0 : event.button !== 1)) {
      return;
    }
    const anchor = event
      .composedPath()
      .find(
        (node): node is Element =>
          node instanceof Element && (node.localName === "a" || node.localName === "area"),
      );
    const href =
      anchor?.getAttribute("href") ??
      anchor?.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    if (!href || !URL.canParse(href, document.baseURI)) {
      return;
    }
    const url = new URL(href, document.baseURI);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return;
    }
    event.preventDefault();
    ipcRenderer.send("htmlPreview:openExternal", url.href);
  };
  window.addEventListener("click", handleLink, true);
  window.addEventListener("auxclick", handleLink, true);
}
