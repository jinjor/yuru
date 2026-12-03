import Type from "typebox";
import { WorktreeId } from "./arg-names.js";
import type { Result } from "./result.js";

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

export const codeSearchContract = {
  invokes: {
    "codeSearch:search": {
      args: Type.Tuple([WorktreeId, Type.String() /* query */]),
      result: Type.Unsafe<Result<CodeSearchResult, { message: string; detail?: string }>>({}),
    },
    "codeSearch:cancel": {
      args: Type.Tuple([WorktreeId]),
      result: Type.Unsafe<void>({}),
    },
  },
};
