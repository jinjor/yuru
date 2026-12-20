import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Preview } from "./preview.js";

// worktree 内のファイルは Changes の更新通知に連動し、worktree 外のファイルだけ 3 秒ごとに読み直す。
// WONTFIX: 省エネ時は非フォーカス中に Changes の巡回が止まるため worktree 内のプレビューも
// 追従しないが、フォーカス復帰で更新され、個別タイマーや監視を足すと複雑になるため割り切る。
export function previewChannels(preview: Preview): {
  "preview:diffDocument": ChannelSource<ChannelTypes["preview:diffDocument"]>;
  "preview:blame": ChannelSource<ChannelTypes["preview:blame"]>;
  "preview:mediaDocument": ChannelSource<ChannelTypes["preview:mediaDocument"]>;
  "preview:html": ChannelSource<ChannelTypes["preview:html"]>;
  "preview:pdf": ChannelSource<ChannelTypes["preview:pdf"]>;
} {
  return {
    "preview:diffDocument": {
      load: (worktreeId, filePath, scope) => preview.diffDocument(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPreview(worktreeId, filePath, scope, invalidate),
    },
    // worktree 外のファイルは git の履歴を持たないので、読み直さない。
    "preview:blame": {
      load: (worktreeId, filePath, scope) => preview.blameFile(worktreeId, filePath, scope),
      attach: ([worktreeId, filePath], invalidate) =>
        preview.attachBlame(worktreeId, filePath, invalidate),
    },
    "preview:mediaDocument": {
      load: (worktreeId, filePath, scope) => preview.mediaDocument(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPreview(worktreeId, filePath, scope, invalidate),
    },
    "preview:html": {
      load: (worktreeId, filePath, scope) => preview.htmlPreview(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachHtmlPreview(worktreeId, filePath, scope, invalidate),
    },
    "preview:pdf": {
      load: (worktreeId, filePath, scope) => preview.pdfPreview(worktreeId, filePath, scope),
      poll: {
        intervalMs: 3000,
        enabled: (_worktreeId, filePath) => preview.isExternalFile(filePath),
      },
      attach: ([worktreeId, filePath, scope], invalidate) =>
        preview.attachPdfPreview(worktreeId, filePath, scope, invalidate),
    },
  };
}
