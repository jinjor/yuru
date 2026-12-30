import type { IpcHandler } from "../../../shared/ipc.js";
import type { CodeNavigation } from "./code-navigation.js";

type CodeNavigationIpcName =
  | "codeNavigation:findDefinition"
  | "codeNavigation:findReferences"
  | "codeNavigation:cancelReferenceSearch"
  | "codeNavigation:showCodeMenu";

export function createCodeNavigationHandlers(codeNavigation: CodeNavigation): {
  [K in CodeNavigationIpcName]: IpcHandler<K>;
} {
  return {
    "codeNavigation:findDefinition": (worktreeId, origin) =>
      codeNavigation.findDefinition(worktreeId, origin),
    "codeNavigation:findReferences": (worktreeId, origin) =>
      codeNavigation.findReferences(worktreeId, origin),
    "codeNavigation:cancelReferenceSearch": () => codeNavigation.cancelReferenceSearch(),
    "codeNavigation:showCodeMenu": (hasSymbol) => codeNavigation.showCodeMenu(hasSymbol),
  };
}
