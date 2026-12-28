import path from "path";
import type { LanguageServerCommand } from "../../../infra/language-server/language-server.js";
import type { Language } from "../language.js";
import { getTypescriptLanguageId } from "./language-id.js";
import { selectReferenceScope } from "./reference-scope.js";

// TypeScript 7 が同梱する、LSP の言語サーバーを使う。実行ファイルは OS と CPU ごとの
// パッケージに分かれていて、typescript と一緒に入る。
function getServerCommand(): LanguageServerCommand {
  const packageJsonPath = require.resolve(
    `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
  );
  return {
    command: path.join(path.dirname(packageJsonPath), "lib", "tsc"),
    args: ["--lsp", "--stdio"],
    // 型定義を npm から勝手に取り寄せさせない。
    settings: { tsserver: { automaticTypeAcquisition: { enabled: false } } },
  };
}

export const typescriptLanguage: Language = {
  id: "typescript",
  getLanguageId: getTypescriptLanguageId,
  getServerCommand,
  // どの tsconfig.json のものかはサーバーがファイルごとに決めるので、worktree に 1 つでよい。
  findServerRoot: (worktreePath) => Promise.resolve(worktreePath),
  isSourcePath: (relativePath) => !relativePath.split(path.sep).includes("node_modules"),
  selectReferenceScope,
};
