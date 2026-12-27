import type { GitChangeScope } from "../../shared/changes";

export interface PreviewSelection {
  path: string;
  line?: number;
  scope?: GitChangeScope;
}

export function isExternalPath(path: string): boolean {
  return path.startsWith("/");
}
