import Type, { type TSchema } from "typebox";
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

export interface CodeSearchInvokes {
  "codeSearch:search": { result: Result<CodeSearchResult, { message: string; detail?: string }> };
  "codeSearch:cancel": { result: void };
}

export const codeSearchInvokeArgs = {
  "codeSearch:search": Type.Tuple([WorktreeId, Type.String() /* query */]),
  "codeSearch:cancel": Type.Tuple([WorktreeId]),
} satisfies { [K in keyof CodeSearchInvokes]: TSchema };
