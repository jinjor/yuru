import type {
  LanguageServerCommand,
  OpenDocument,
} from "../../infra/language-server/language-server.js";

export interface ReferenceScopeQuery {
  worktreePath: string;
  originPath: string;
  // 定義のあるファイル。見つからないか、worktree の外なら null。
  definitionPath: string | null;
  // 探す対象の名前。別名で取り込まれていれば、起点と定義元の両方を含む。
  symbolNames: readonly string[];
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
  // まだ読み込まれていない別プロジェクトの参照を拾うための補助。不要な言語は省略する。
  selectReferenceScope?(query: ReferenceScopeQuery): Promise<ReferenceScope>;
}
