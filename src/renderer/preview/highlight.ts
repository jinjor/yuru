import type { BundledLanguage, Highlighter, ThemedToken } from "shiki";
import { collectCodeSymbols, isCodeNavigationPath, type CodeSymbolRange } from "./codeSymbols";

const theme = "dark-plus";

let highlighterPromise: Promise<Highlighter> | null = null;

const defaultLangs: BundledLanguage[] = [
  "typescript",
  "javascript",
  "tsx",
  "jsx",
  "json",
  "json5",
  "html",
  "css",
  "markdown",
  "yaml",
  "toml",
  "bash",
  "python",
  "rust",
  "go",
  "c",
  "cpp",
  "objective-c",
  "objective-cpp",
  "cmake",
  "dockerfile",
  "proto",
  "sql",
  "terraform",
  "diff",
];

export function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = import("shiki").then(({ createHighlighter }) =>
      createHighlighter({
        themes: [theme],
        langs: defaultLangs,
      }),
    );
  }
  return highlighterPromise;
}

const extensionToLang: Record<string, BundledLanguage> = {
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  mts: "typescript",
  cts: "typescript",
  json: "json",
  json5: "json5",
  html: "html",
  htm: "html",
  css: "css",
  md: "markdown",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  py: "python",
  rs: "rust",
  go: "go",
  c: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  h: "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  "h++": "cpp",
  inl: "cpp",
  ipp: "cpp",
  tpp: "cpp",
  ixx: "cpp",
  cppm: "cpp",
  m: "objective-c",
  mm: "objective-cpp",
  cmake: "cmake",
  dockerfile: "dockerfile",
  proto: "proto",
  sql: "sql",
  tf: "terraform",
  tfvars: "terraform",
};

function detectLanguage(filePath: string): BundledLanguage | null {
  const fileName = filePath.split("/").pop()?.toLowerCase();
  if (fileName?.startsWith("dockerfile.")) {
    return "dockerfile";
  }
  if (fileName === "cmakelists.txt") {
    return "cmake";
  }

  const ext = fileName?.split(".").pop();
  if (!ext) {
    return null;
  }
  return extensionToLang[ext] ?? null;
}

export interface TokenizedLine {
  tokens: ThemedToken[];
  symbols?: CodeSymbolRange[];
}

export async function tokenizeCode(
  code: string,
  filePath: string | null,
  fileSize: number | null,
): Promise<TokenizedLine[]> {
  if (!filePath || !isCodeNavigationPath(filePath)) {
    return await highlightLines(code, filePath, fileSize);
  }
  const lines = await highlightLines(code, filePath, fileSize, { includeScopes: true });
  return lines.map(({ tokens }) => ({
    tokens: stripTokenExplanations(tokens),
    symbols: collectCodeSymbols(tokens),
  }));
}

function stripTokenExplanations(tokens: readonly ThemedToken[]): ThemedToken[] {
  return tokens.map((token) => ({ ...token, explanation: undefined }));
}

async function highlightLines(
  code: string,
  filePath: string | null,
  fileSize: number | null,
  { includeScopes = false } = {},
): Promise<TokenizedLine[]> {
  if (!filePath || (fileSize ?? 0) > 250_000) {
    return plainTokenize(code);
  }

  const lang = detectLanguage(filePath);
  if (!lang) {
    return plainTokenize(code);
  }

  try {
    const highlighter = await getHighlighter();
    const loadedLangs = highlighter.getLoadedLanguages();
    if (!loadedLangs.includes(lang)) {
      try {
        await highlighter.loadLanguage(lang as Parameters<Highlighter["loadLanguage"]>[0]);
      } catch {
        return plainTokenize(code);
      }
    }

    const result = highlighter.codeToTokens(code, {
      lang,
      theme,
      includeExplanation: includeScopes ? "scopeName" : false,
    });

    return result.tokens.map((lineTokens) => ({ tokens: lineTokens }));
  } catch {
    return plainTokenize(code);
  }
}

function plainTokenize(code: string): TokenizedLine[] {
  return code.split("\n").map((line) => ({
    tokens: [{ content: line, color: "#d4d4d4", offset: 0 }],
  }));
}

export function tokenizeFence(
  highlighter: Highlighter,
  code: string,
  lang: string,
): ThemedToken[][] | null {
  const id = lang.toLowerCase();
  if (!highlighter.getLoadedLanguages().includes(id)) {
    return null;
  }
  return highlighter.codeToTokens(code, { lang: id as BundledLanguage, theme }).tokens;
}
