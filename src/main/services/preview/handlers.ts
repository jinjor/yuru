import type { IpcHandler } from "../../../shared/ipc.js";
import type { Preview } from "./preview.js";

type PreviewChannel =
  | "preview:readDiffDocument"
  | "preview:blame"
  | "preview:commitMessage"
  | "preview:findPullRequestsContainingCommit"
  | "preview:openExternal";

export function previewHandlers(preview: Preview): { [K in PreviewChannel]: IpcHandler<K> } {
  return {
    "preview:readDiffDocument": (worktreeId, filePath, scope) =>
      preview.diffDocument(worktreeId, filePath, scope),
    "preview:blame": (worktreeId, filePath, scope) =>
      preview.blameFile(worktreeId, filePath, scope),
    "preview:commitMessage": (worktreeId, oid) => preview.commitMessage(worktreeId, oid),
    "preview:findPullRequestsContainingCommit": (worktreeId, oid) =>
      preview.findPullRequestsContainingCommit(worktreeId, oid),
    "preview:openExternal": (url) => {
      preview.openHtmlPreviewLink(url);
    },
  };
}
