import type { CommandHandler } from "../../../shared/ipc.js";
import type { Preview } from "./preview.js";

type PreviewCommand =
  | "git:diffDocument"
  | "git:blame"
  | "git:commitMessage"
  | "htmlPreview:create"
  | "htmlPreview:release"
  | "pdfPreview:create"
  | "pdfPreview:release";

export function previewHandlers(preview: Preview): { [K in PreviewCommand]: CommandHandler<K> } {
  return {
    "git:diffDocument": (worktreeId, filePath, scope) =>
      preview.diffDocument(worktreeId, filePath, scope),
    "git:blame": (worktreeId, filePath, scope) => preview.blame(worktreeId, filePath, scope),
    "git:commitMessage": (worktreeId, oid) => preview.commitMessage(worktreeId, oid),
    "htmlPreview:create": (worktreeId, filePath, content) =>
      preview.createHtmlPreview(worktreeId, filePath, content),
    "htmlPreview:release": (grantId) => preview.releaseHtmlPreview(grantId),
    "pdfPreview:create": (worktreeId, filePath, scope) =>
      preview.createPdfPreview(worktreeId, filePath, scope),
    "pdfPreview:release": (grantId) => preview.releasePdfPreview(grantId),
  };
}
