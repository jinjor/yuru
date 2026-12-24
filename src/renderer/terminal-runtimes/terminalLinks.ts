import { findExternalUrls } from "./externalUrls.js";

export type TerminalLink =
  | {
      // ファイルかディレクトリかは区別しない。クリック時に解決して開き方を決める。
      kind: "path";
      text: string;
      startIndex: number;
      path: string;
      line?: number;
    }
  | {
      kind: "url";
      text: string;
      startIndex: number;
      url: string;
    };

export interface ExtraTerminalLink {
  text: string;
  startIndex: number;
  url: string;
}

export type ExtraTerminalLinkFinder = (lineText: string) => ExtraTerminalLink[];

// パスに使われる文字の並びと、続く `:行` / `:行:列`。パスとして扱うかは isPathLike で形から判定する。
// 並びの途中からは拾わない (`src/nested/dir` の `/nested/dir` や `~/.claude` の `/.claude` を絶対パスとみなさない)。
const pathCandidatePattern = /(?<![\w.+~/-])(?:~\/[\w.+/-]*|[\w.+/-]+)(?::(\d+)(?::\d+)?)?/g;

// 形だけでパスと言い切れるものに限る。`and/or` や `10/12` のような表記と区別できないため、
// 拡張子も先頭の `./` も末尾の `/` もない相対パス (`src/renderer`) は拾わない。
function isPathLike(path: string): boolean {
  return (
    // 絶対パス。`/12` のような分数表記を拾わないよう、2 階層以上か末尾の `/` を要求する。
    /^\/[\w.+-]+\//.test(path) ||
    // `~/` で始まるホーム基準のパス。`~//` は除く。
    /^~\/(?:$|[\w.+-])/.test(path) ||
    // `./` か `../` で始まる相対パス。
    /^\.\.?\//.test(path) ||
    // 末尾の `/` でディレクトリと明示したもの。`/` や `//` だけのものは除く。
    /[\w.+-]\/$/.test(path) ||
    // 拡張子。最後の `/` より後ろに、先頭でも末尾でもない `.` があるもの (`.gitignore` 等は除く)。
    /[^/.]\.[^/.]+$/.test(path)
  );
}

export function findTerminalLinks(
  lineText: string,
  findExtraLinks?: ExtraTerminalLinkFinder,
): TerminalLink[] {
  const urlLinks = findUrlLinks(lineText);
  const extraLinks: TerminalLink[] = findExtraLinks
    ? findExtraLinks(lineText)
        .filter(
          (link) => !overlapsAnyLink(link.startIndex, link.startIndex + link.text.length, urlLinks),
        )
        .map((link) => ({ kind: "url", ...link }))
    : [];
  const pathLinks = findPathLinks(lineText, [...urlLinks, ...extraLinks]);
  return [...urlLinks, ...extraLinks, ...pathLinks].sort((a, b) => a.startIndex - b.startIndex);
}

function findUrlLinks(lineText: string): TerminalLink[] {
  return findExternalUrls(lineText).map((match) => {
    return {
      kind: "url",
      text: match.url,
      startIndex: match.startIndex,
      url: match.url,
    };
  });
}

function findPathLinks(lineText: string, urlLinks: readonly TerminalLink[]): TerminalLink[] {
  const links: TerminalLink[] = [];
  let match: RegExpExecArray | null;

  pathCandidatePattern.lastIndex = 0;
  while ((match = pathCandidatePattern.exec(lineText)) !== null) {
    const startIndex = match.index;
    const lineMatch = match[0].match(/:(\d+)(?::\d+)?$/);
    const suffix = lineMatch?.[0] ?? "";
    // 文末に続くピリオドはパスに含めない ("see /tmp/mock." の '.' を外す)
    const path = match[0].slice(0, match[0].length - suffix.length).replace(/\.+$/, "");
    const text = path + suffix;
    if (!isPathLike(path) || overlapsAnyLink(startIndex, startIndex + text.length, urlLinks)) {
      continue;
    }

    links.push({
      kind: "path",
      text,
      startIndex,
      path,
      line: lineMatch ? parseInt(lineMatch[1], 10) : undefined,
    });
  }

  return links;
}

function overlapsAnyLink(
  startIndex: number,
  endIndex: number,
  links: readonly TerminalLink[],
): boolean {
  return links.some(
    (link) => startIndex < link.startIndex + link.text.length && endIndex > link.startIndex,
  );
}
