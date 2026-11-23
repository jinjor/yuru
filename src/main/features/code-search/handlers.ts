import type { CommandHandler } from "../../../shared/ipc.js";
import type { CodeSearch } from "./code-search.js";

export function searchHandlers(codeSearch: CodeSearch): {
  [K in "codeSearch:search" | "codeSearch:cancel"]: CommandHandler<K>;
} {
  return {
    "codeSearch:search": (worktreeId, query) => codeSearch.search(worktreeId, query),
    "codeSearch:cancel": (worktreeId) => codeSearch.cancel(worktreeId),
  };
}
