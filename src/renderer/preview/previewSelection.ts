import type { GitChangeScope } from "../../shared/changes";

export interface PreviewSelection {
  path: string;
  line?: number;
  scope?: GitChangeScope;
}

// 開くときに見せる行。同じ行を開き直したときもスクロールするよう、開くたびに別のオブジェクトを渡す。
export interface ScrollTarget {
  line?: number;
}

export function isExternalPath(path: string): boolean {
  return path.startsWith("/");
}
