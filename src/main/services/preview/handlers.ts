import type { IpcHandler } from "../../../shared/ipc.js";
import type { Preview } from "./preview.js";

type PreviewIpcName =
  | "preview:readDiffDocument"
  | "preview:commitMessage"
  | "preview:findPullRequestsContainingCommit"
  | "preview:openHtmlInBrowser"
  | "preview:openExternal";

export function createPreviewHandlers(preview: Preview): { [K in PreviewIpcName]: IpcHandler<K> } {
  return {
    "preview:readDiffDocument": (worktreeId, filePath, scope) =>
      preview.loadDiffDocument(worktreeId, filePath, scope),
    "preview:commitMessage": (worktreeId, oid) => preview.loadCommitMessage(worktreeId, oid),
    "preview:findPullRequestsContainingCommit": (worktreeId, oid) =>
      preview.findPullRequestsContainingCommit(worktreeId, oid),
    "preview:openHtmlInBrowser": (worktreeId, filePath) =>
      preview.openHtmlInBrowser(worktreeId, filePath),
    "preview:openExternal": (url) => {
      preview.openHtmlPreviewLink(url);
    },
  };
}
