import type { IpcHandler } from "../../../shared/ipc.js";
import type { CodeSearch } from "./code-search.js";

export function searchHandlers(codeSearch: CodeSearch): {
  [K in "codeSearch:search" | "codeSearch:cancel"]: IpcHandler<K>;
} {
  return {
    "codeSearch:search": (worktreeId, query) => codeSearch.searchWorktreeCode(worktreeId, query),
    "codeSearch:cancel": (worktreeId) => codeSearch.cancelCodeSearch(worktreeId),
  };
}
