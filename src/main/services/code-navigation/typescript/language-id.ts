import path from "path";

export function getTypescriptLanguageId(filePath: string): string {
  return path.extname(filePath).toLowerCase() === ".tsx" ? "typescriptreact" : "typescript";
}
