import Type, { type Static } from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";
import type { CodeSearchFileResult } from "./code-search.js";

export const CODE_NAVIGATION_EXTENSIONS = ["ts", "tsx", "mts", "cts"] as const;

const HasSymbol = Type.Boolean();

const CodeNavigationOrigin = Type.Object({
  path: FilePath,
  content: Type.String(),
  lineNumber: Type.Integer(),
  utf16Column: Type.Integer(),
  symbolName: Type.String(),
});
export type CodeNavigationOrigin = Static<typeof CodeNavigationOrigin>;

export interface CodeLocation {
  path: string;
  lineNumber: number;
}

export interface CodeReferences {
  files: CodeSearchFileResult[];
  referenceCount: number;
  truncated: boolean;
}

export type CodeReferencesError =
  | { kind: "worktree-unavailable" }
  | { kind: "interrupted" }
  | { kind: "analysis-failed"; message: string; detail?: string };

export const codeNavigationContract = {
  invokes: {
    "codeNavigation:findDefinition": {
      args: Type.Tuple([WorktreeId, CodeNavigationOrigin]),
      result: Type.Unsafe<CodeLocation | null>({}),
    },
    "codeNavigation:findReferences": {
      args: Type.Tuple([WorktreeId, CodeNavigationOrigin]),
      result: Type.Unsafe<CodeReferences>({}),
      error: Type.Unsafe<CodeReferencesError>({}),
    },
    "codeNavigation:cancelReferenceSearch": {
      args: Type.Tuple([]),
      result: Type.Unsafe<void>({}),
    },
    "codeNavigation:showCodeMenu": {
      args: Type.Tuple([HasSymbol]),
      result: Type.Unsafe<boolean>({}),
    },
  },
};
