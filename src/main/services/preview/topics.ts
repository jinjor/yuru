import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Preview } from "./preview.js";

// worktree 内のファイルは Changes の更新通知に連動し、worktree 外のファイルだけ 3 秒ごとに読み直す。
export function previewTopics(preview: Preview): {
  "preview:diffDocument": TopicSource<TopicTypes["preview:diffDocument"]>;
  "preview:blame": TopicSource<TopicTypes["preview:blame"]>;
  "preview:mediaDocument": TopicSource<TopicTypes["preview:mediaDocument"]>;
  "preview:html": TopicSource<TopicTypes["preview:html"]>;
  "preview:pdf": TopicSource<TopicTypes["preview:pdf"]>;
} {
  return {
    "preview:diffDocument": {
      load: (worktreeId, filePath, scope) =>
        preview.diffDocument(worktreeId, filePath, scope ?? undefined),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPreview(worktreeId, filePath, scope, invalidate),
    },
    // worktree 外のファイルは git の履歴を持たないので、読み直さない。
    "preview:blame": {
      load: (worktreeId, filePath, scope) =>
        preview.blameFile(worktreeId, filePath, scope ?? undefined),
      attach: ([worktreeId, filePath], invalidate) =>
        preview.attachBlame(worktreeId, filePath, invalidate),
    },
    "preview:mediaDocument": {
      load: (worktreeId, filePath, scope) =>
        preview.mediaDocument(worktreeId, filePath, scope ?? undefined),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPreview(worktreeId, filePath, scope, invalidate),
    },
    "preview:html": {
      load: (worktreeId, filePath, scope) =>
        preview.htmlPreview(worktreeId, filePath, scope ?? undefined),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachHtmlPreview(worktreeId, filePath, scope, invalidate),
    },
    "preview:pdf": {
      load: (worktreeId, filePath, scope) =>
        preview.pdfPreview(worktreeId, filePath, scope ?? undefined),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPdfPreview(worktreeId, filePath, scope, invalidate),
    },
  };
}
