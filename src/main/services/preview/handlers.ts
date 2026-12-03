import type { IpcHandler } from "../../../shared/ipc.js";
import type { Preview } from "./preview.js";

type PreviewChannel =
  | "preview:readDiffDocument"
  | "preview:blame"
  | "preview:commitMessage"
  | "preview:createHtml"
  | "preview:releaseHtml"
  | "preview:openExternal"
  | "preview:createPdf"
  | "preview:releasePdf";

export function previewHandlers(preview: Preview): { [K in PreviewChannel]: IpcHandler<K> } {
  return {
    "preview:readDiffDocument": (worktreeId, filePath, scope) =>
      preview.diffDocument(worktreeId, filePath, scope),
    "preview:blame": (worktreeId, filePath, scope) => preview.blame(worktreeId, filePath, scope),
    "preview:commitMessage": (worktreeId, oid) => preview.commitMessage(worktreeId, oid),
    "preview:createHtml": (worktreeId, filePath, content) =>
      preview.createHtmlPreview(worktreeId, filePath, content),
    "preview:releaseHtml": (grantId) => preview.releaseHtmlPreview(grantId),
    "preview:openExternal": (url) => {
      preview.openHtmlPreviewLink(url);
    },
    "preview:createPdf": (worktreeId, filePath, scope) =>
      preview.createPdfPreview(worktreeId, filePath, scope),
    "preview:releasePdf": (grantId) => preview.releasePdfPreview(grantId),
  };
}
