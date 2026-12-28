import type {
  LanguageServerCommand,
  OpenDocument,
} from "../../infra/language-server/language-server.js";

// 参照検索で分かっている、対象のシンボルが現れる箇所。
export interface SymbolMention {
  path: string;
  // その箇所に書かれている名前。別名で取り込まれていれば、元の名前と違う。
  text: string;
}

export interface ReferenceScopeQuery {
  worktreePath: string;
  originPath: string;
  // 定義のあるファイル。見つからないか、worktree の外なら null。
  definitionPath: string | null;
  mentions: readonly SymbolMention[];
}

// 参照を漏れなく探すために、起点のファイルのほかに開いておくもの。
export interface ReferenceScope {
  documents: OpenDocument[];
  // 上限に達して、開ききれていない。
  truncated: boolean;
}

// 言語ごとの、解析サーバーの使い方。
export interface Language {
  id: string;
  getLanguageId(filePath: string): string;
  getServerCommand(): LanguageServerCommand;
  // filePath を解析するサーバーに開かせるディレクトリ。
  findServerRoot(worktreePath: string, filePath: string): Promise<string>;
  // 定義の結果のうち、画面から開いてよいものか。
  isSourcePath(relativePath: string): boolean;
  selectReferenceScope(query: ReferenceScopeQuery): Promise<ReferenceScope>;
}
