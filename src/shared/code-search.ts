import Type from "typebox";
import { WorktreeId } from "./arg-names.js";

export type CodeSearchError =
  | { kind: "worktree-unavailable" }
  | { kind: "search-failed"; message: string; detail?: string };

export interface CodeSearchRange {
  start: number;
  end: number;
}

export interface CodeSearchMatch {
  lineNumber: number;
  line: string;
  ranges: CodeSearchRange[];
}

export interface CodeSearchFileResult {
  path: string;
  matches: CodeSearchMatch[];
}

export interface CodeSearchResult {
  query: string;
  files: CodeSearchFileResult[];
  matchCount: number;
  limit: number;
  truncated: boolean;
}

const Query = Type.String();
const CaseSensitive = Type.Boolean();

export const codeSearchContract = {
  invokes: {
    "codeSearch:search": {
      args: Type.Tuple([WorktreeId, Query, CaseSensitive]),
      result: Type.Unsafe<CodeSearchResult>({}),
      error: Type.Unsafe<CodeSearchError>({}),
    },
    "codeSearch:cancel": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<void>({}),
    },
  },
};
