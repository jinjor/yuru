import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Preview } from "./preview.js";

// 中身が動きうるファイルだけ、表示している間は追いかける。
export function previewTopics(preview: Preview): {
  "preview:diffDocument": TopicSource<TopicTypes["preview:diffDocument"]>;
  "preview:mediaDocument": TopicSource<TopicTypes["preview:mediaDocument"]>;
} {
  return {
    "preview:diffDocument": {
      load: (worktreeId, filePath, scope) =>
        preview.diffDocument(worktreeId, filePath, scope ?? undefined),
      poll: { intervalMs: 3000, enabled: (_worktreeId, _filePath, _scope, follow) => follow },
    },
    "preview:mediaDocument": {
      load: (worktreeId, filePath, scope) =>
        preview.mediaDocument(worktreeId, filePath, scope ?? undefined),
      poll: { intervalMs: 3000, enabled: (_worktreeId, _filePath, _scope, follow) => follow },
    },
  };
}
