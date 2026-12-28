import path from "path";
import type { LanguageServerCommand } from "../../../infra/language-server/language-server.js";
import type { Language } from "../language.js";
import { getTypescriptLanguageId } from "./language-id.js";
import { selectReferenceScope } from "./reference-scope.js";

function getServerCommand(): LanguageServerCommand {
  const packageJsonPath = require.resolve(
    `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
  );
  return {
    command: path.join(path.dirname(packageJsonPath), "lib", "tsc"),
    args: ["--lsp", "--stdio"],
    settings: { tsserver: { automaticTypeAcquisition: { enabled: false } } },
  };
}

export const typescriptLanguage: Language = {
  id: "typescript",
  getLanguageId: getTypescriptLanguageId,
  getServerCommand,
  findServerRoot: (worktreePath) => Promise.resolve(worktreePath),
  isSourcePath: (relativePath) => !relativePath.split(path.sep).includes("node_modules"),
  selectReferenceScope,
};
