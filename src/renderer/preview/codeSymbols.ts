import type { ThemedToken } from "shiki";
import { CODE_NAVIGATION_EXTENSIONS } from "../../shared/code-navigation";

// 行の中で、定義ジャンプと参照検索の起点にできる範囲。識別子か、import のパス (引用符は含まない)。
export interface CodeSymbolRange {
  start: number;
  end: number;
}

const IDENTIFIERS = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu;
// 数値の途中 (1e5 の e5 など) を識別子と間違えないよう、語の全体を見る。
const WORDS = /[$\u200c\u200d\p{ID_Continue}]+/gu;

// 識別子ではないものの scope (TextMate 文法が付ける種類の名前)。
const NON_SYMBOL_SCOPE =
  /^(?:comment|string|keyword|storage|constant\.(?:language|numeric|character)|punctuation|variable\.language|support\.type\.(?:primitive|builtin)|meta\.jsx\.children)\b/;
const MODULE_SCOPE = /^meta\.(?:import|import-equals\.external|export)\.(?!default)/;
const DYNAMIC_MODULE_PREFIX = /\b(?:import|require)\s*\(\s*["']$/;

export function isCodeNavigationPath(filePath: string): boolean {
  const lowerCasePath = filePath.toLowerCase();
  return CODE_NAVIGATION_EXTENSIONS.some((extension) => lowerCasePath.endsWith(`.${extension}`));
}

// 1 行分のトークンから集める。scope の付いていないトークン (大きくて色分けしないファイル) では、
// 識別子の形をした語をすべて起点にできるものとする。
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
