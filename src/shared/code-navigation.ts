import Type, { type Static } from "typebox";
import { FilePath, WorktreeId } from "./arg-names.js";
import type { CodeSearchFileResult } from "./code-search.js";

// 定義ジャンプと参照検索ができるファイルの拡張子。
export const CODE_NAVIGATION_EXTENSIONS = ["ts", "tsx", "mts", "cts"] as const;

// 問い合わせの起点。content は画面に出している本文で、staged や committed の差分では
// 作業ツリーのファイルと違うことがある。
const CodeNavigationOrigin = Type.Object({
  path: FilePath,
  content: Type.String(),
  // 1 始まりの行番号。
  line: Type.Integer(),
  // 行の先頭からの位置。UTF-16 で数える。
  column: Type.Integer(),
  // その位置にある識別子か、import のパス。
  symbolName: Type.String(),
});
export type CodeNavigationOrigin = Static<typeof CodeNavigationOrigin>;

export interface CodeLocation {
  // worktree 基準の相対パス。
  path: string;
  lineNumber: number;
}

// 参照の一覧。matches は参照 1 つにつき 1 件。
export interface CodeReferences {
  files: CodeSearchFileResult[];
  referenceCount: number;
  // 参照の数か、探す範囲が上限に達していて、これで全部とは限らない。
  truncated: boolean;
}

export type CodeReferencesError =
  | { kind: "worktree-unavailable" }
  // 後から始めた解析に譲って、途中でやめた。
  | { kind: "interrupted" }
  | { kind: "analysis-failed"; message: string; detail?: string };

export const codeNavigationContract = {
  invokes: {
    // 定義の場所。見つからないとき、worktree の外や node_modules にあるとき、起点そのものが
    // 定義のときは null。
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
    // コードの右クリックメニューを出す。参照検索が選ばれたら true、選ばずに閉じたら false。
    "codeNavigation:showCodeMenu": {
      args: Type.Tuple([Type.Boolean() /* hasSymbol */]),
      result: Type.Unsafe<boolean>({}),
    },
  },
};
