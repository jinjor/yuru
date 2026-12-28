import path from "path";

// LSP の決まりにある、本文の言語の名前。
export function getTypescriptLanguageId(filePath: string): string {
  return path.extname(filePath).toLowerCase() === ".tsx" ? "typescriptreact" : "typescript";
}
