import type { IpcHandler } from "../../../shared/ipc.js";
import type { CodeSearch } from "./code-search.js";

export function createSearchHandlers(codeSearch: CodeSearch): {
  [K in "codeSearch:search" | "codeSearch:cancel"]: IpcHandler<K>;
} {
  return {
    "codeSearch:search": (worktreeId, query, caseSensitive) =>
      codeSearch.searchWorktreeCode(worktreeId, query, caseSensitive),
    "codeSearch:cancel": (worktreeId) => codeSearch.cancelCodeSearch(worktreeId),
  };
}
