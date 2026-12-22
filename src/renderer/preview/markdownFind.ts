// HTML のインライン (phrasing) 要素。この中のテキストは前後と地続きに読めるので繋げて検索し、
// それ以外の要素の境目では切る (別々の段落の末尾と先頭が繋がって誤ヒットしないように)。
const inlineTagNames = new Set([
  "A",
  "ABBR",
  "B",
  "BDI",
  "BDO",
  "BR",
  "CITE",
  "CODE",
  "DATA",
  "DEL",
  "DFN",
  "EM",
  "I",
  "IMG",
  "INS",
  "KBD",
  "MARK",
  "Q",
  "RP",
  "RT",
  "RUBY",
  "S",
  "SAMP",
  "SMALL",
  "SPAN",
  "STRONG",
  "SUB",
  "SUP",
  "TIME",
  "U",
  "VAR",
  "WBR",
]);

// 部分一致。閲覧モードの検索と同じ扱いにする。
// 改行や連続する空白は DOM にある通りに扱う (表示上は空白 1 個に見えるので、そこをまたぐ
// 語句は探せない)。
export function findTextRanges(root: HTMLElement, query: string, caseSensitive = false): Range[] {
  if (query.length === 0) {
    return [];
  }
  const needle = caseSensitive ? query : query.toLowerCase();
  const ranges: Range[] = [];

  for (const block of collectTextBlocks(root)) {
    const rawText = block.map((node) => node.data).join("");
    const text = caseSensitive ? rawText : rawText.toLowerCase();
    let from = 0;
    while (from <= text.length - needle.length) {
      const found = text.indexOf(needle, from);
      if (found < 0) {
        break;
      }
      ranges.push(createRange(block, found, found + needle.length));
      from = found + needle.length;
    }
  }

  return ranges;
}

// テキストノードを、続けて 1 つの文字列として検索する単位にまとめる。
function collectTextBlocks(root: HTMLElement): Text[][] {
  const blocks: Text[][] = [];
  let current: Text[] = [];

  const flush = (): void => {
    if (current.length > 0) {
      blocks.push(current);
      current = [];
    }
  };

  const walk = (element: Element): void => {
    for (const node of element.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        current.push(node as Text);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) {
        continue;
      }
      const child = node as Element;
      if (inlineTagNames.has(child.tagName)) {
        walk(child);
        continue;
      }
      flush();
      walk(child);
      flush();
    }
  };

  walk(root);
  flush();
  return blocks;
}

// まとめたテキスト内の位置 [start, end) を、テキストノードをまたげる Range に直す。
function createRange(nodes: readonly Text[], start: number, end: number): Range {
  const range = document.createRange();
  let consumed = 0;

  for (const node of nodes) {
    const nodeEnd = consumed + node.length;
    if (start >= consumed && start < nodeEnd) {
      range.setStart(node, start - consumed);
    }
    if (end > consumed && end <= nodeEnd) {
      range.setEnd(node, end - consumed);
      break;
    }
    consumed = nodeEnd;
  }

  return range;
}
