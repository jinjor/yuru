import type { ThemedToken } from "shiki";
import { CODE_NAVIGATION_EXTENSIONS } from "../../../shared/code-navigation";

export interface CodeSymbolRange {
  start: number;
  end: number;
}

const IDENTIFIERS = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu;
const WORDS = /[$\u200c\u200d\p{ID_Continue}]+/gu;

const NON_SYMBOL_SCOPE =
  /^(?:comment|string|keyword|storage|constant\.(?:language|numeric|character)|punctuation|variable\.language|support\.type\.(?:primitive|builtin)|meta\.jsx\.children)\b/;
const MODULE_SCOPE = /^meta\.(?:import|import-equals\.external|export)\.(?!default)/;
const DYNAMIC_MODULE_PREFIX = /\b(?:import|require)\s*\(\s*["']$/;

export function isCodeNavigationPath(filePath: string): boolean {
  const lowerCasePath = filePath.toLowerCase();
  return CODE_NAVIGATION_EXTENSIONS.some((extension) => lowerCasePath.endsWith(`.${extension}`));
}

export function collectCodeSymbols(tokens: readonly ThemedToken[]): CodeSymbolRange[] {
  const symbols: CodeSymbolRange[] = [];
  const lineText = tokens.map((token) => token.content).join("");
  let offset = 0;
  for (const token of tokens) {
    for (const { content, scopes } of token.explanation ?? [
      { content: token.content, scopes: [] },
    ]) {
      const innermostScope = scopes.at(-1)?.scopeName ?? "";
      if (!NON_SYMBOL_SCOPE.test(innermostScope)) {
        symbols.push(...findIdentifiers(content, offset));
      } else if (
        innermostScope.startsWith("string.quoted") &&
        (scopes.some(({ scopeName }) => MODULE_SCOPE.test(scopeName)) ||
          DYNAMIC_MODULE_PREFIX.test(lineText.slice(0, offset)))
      ) {
        symbols.push({ start: offset, end: offset + content.length });
      }
      offset += content.length;
    }
  }
  return symbols;
}

function findIdentifiers(text: string, offset: number): CodeSymbolRange[] {
  return Array.from(text.matchAll(WORDS))
    .filter(([word]) => word.match(IDENTIFIERS)?.[0] === word)
    .map((match) => ({
      start: offset + match.index,
      end: offset + match.index + match[0].length,
    }));
}
