import type { CommandHandler } from "../../../shared/ipc.js";
import type { CodeSearch } from "./code-search.js";

export function searchHandlers(codeSearch: CodeSearch): {
  [K in "search:code" | "search:cancelCode"]: CommandHandler<K>;
} {
  return {
    "search:code": (worktreeId, query) => codeSearch.search(worktreeId, query),
    "search:cancelCode": (worktreeId) => codeSearch.cancel(worktreeId),
  };
}
