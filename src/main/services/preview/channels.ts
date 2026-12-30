import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Preview } from "./preview.js";

export function createPreviewChannels(preview: Preview): {
  "preview:diffDocument": ChannelSource<ChannelTypes["preview:diffDocument"]>;
  "preview:blame": ChannelSource<ChannelTypes["preview:blame"]>;
  "preview:mediaDocument": ChannelSource<ChannelTypes["preview:mediaDocument"]>;
  "preview:html": ChannelSource<ChannelTypes["preview:html"]>;
  "preview:pdf": ChannelSource<ChannelTypes["preview:pdf"]>;
} {
  return {
    "preview:diffDocument": {
      load: (worktreeId, filePath, scope) => preview.loadDiffDocument(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        isEnabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPreview(worktreeId, filePath, scope, invalidate),
    },
    "preview:blame": {
      load: (worktreeId, filePath, scope) => preview.loadBlame(worktreeId, filePath, scope),
      attach: ([worktreeId, filePath], invalidate) =>
        preview.attachBlame(worktreeId, filePath, invalidate),
    },
    "preview:mediaDocument": {
      load: (worktreeId, filePath, scope) => preview.loadMediaDocument(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        isEnabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPreview(worktreeId, filePath, scope, invalidate),
    },
    "preview:html": {
      load: (worktreeId, filePath, scope) => preview.loadHtmlPreview(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        isEnabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachHtmlPreview(worktreeId, filePath, scope, invalidate),
    },
    "preview:pdf": {
      load: (worktreeId, filePath, scope) => preview.loadPdfPreview(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        isEnabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPdfPreview(worktreeId, filePath, scope, invalidate),
    },
  };
}
