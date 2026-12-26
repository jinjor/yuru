import type { GitChangeScope } from "../../shared/changes";

export interface PreviewSelection {
  // worktree 内のファイルは worktree 基準の相対パス、外のファイルは絶対パス。
  path: string;
  line?: number;
  // Changes pane から選んだ時だけ入る。なしは CodePanel 側で作業状態から解決する。
  scope?: GitChangeScope;
}

// 右ペインのパス (PreviewSelection の path と同じ形) が worktree の外を指すか。
export function isExternalPath(path: string): boolean {
  return path.startsWith("/");
}
