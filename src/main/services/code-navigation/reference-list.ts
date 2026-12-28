import path from "path";
import type { CodeReferences } from "../../../shared/code-navigation.js";
import type { CodeSearchFileResult } from "../../../shared/code-search.js";
import type { FileRange } from "../../infra/language-server/language-server.js";
import { excerptLine } from "../../infra/line-excerpt.js";
import type { SourceTexts } from "./source-texts.js";

const REFERENCE_LIMIT = 500;
const EXCERPT_CONTEXT_BEFORE = 16;

interface FoundReferences {
  references: readonly FileRange[];
  truncated: boolean;
}

export async function buildCodeReferences(
  worktreePath: string,
  { references, truncated }: FoundReferences,
  sourceTexts: SourceTexts,
): Promise<CodeReferences> {
  const shown = references.slice(0, REFERENCE_LIMIT);
  const files: CodeSearchFileResult[] = [];
  for (const reference of shown) {
    const relativePath = formatRelativePath(worktreePath, reference.path);
    let file = files.at(-1);
    if (file?.path !== relativePath) {
      file = { path: relativePath, matches: [] };
      files.push(file);
    }
    const { start, end } = reference.range;
    const line = await sourceTexts.getLine(reference.path, start.line);
    const matchEnd = end.line === start.line ? end.character : line.length;
    file.matches.push({
      lineNumber: start.line + 1,
      ...excerptLine(line, [{ start: start.character, end: matchEnd }], EXCERPT_CONTEXT_BEFORE),
    });
  }
  return {
    files,
    referenceCount: shown.length,
    truncated: truncated || shown.length < references.length,
  };
}

export function formatRelativePath(worktreePath: string, filePath: string): string {
  return path.relative(worktreePath, filePath).split(path.sep).join("/");
}
