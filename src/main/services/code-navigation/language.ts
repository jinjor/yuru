import type {
  LanguageServerCommand,
  OpenDocument,
} from "../../infra/language-server/language-server.js";

export interface ReferenceScopeQuery {
  worktreePath: string;
  originPath: string;
  definitionPath: string | null;
  symbolNames: readonly string[];
}

export interface ReferenceScope {
  documents: OpenDocument[];
  truncated: boolean;
}

export interface Language {
  id: string;
  getLanguageId(filePath: string): string;
  getServerCommand(): LanguageServerCommand;
  findServerRoot(worktreePath: string, filePath: string): Promise<string>;
  isSourcePath(relativePath: string): boolean;
  selectReferenceScope?(query: ReferenceScopeQuery): Promise<ReferenceScope>;
}
