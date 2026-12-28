import type { CodeSymbolRange } from "./codeSymbols";
import styles from "./preview.module.css";

// 文字の高さは行の高さより小さい。行の間に隙間なく反応するよう、上下に足す分。
const LINE_GAP_PX = 4;

// 画面の行 1 つ。children の行と、同じ順・同じ数で渡す。
export interface SurfaceLine {
  // 表示側の行番号。削除行のように持たない行は、起点にならない。
  lineNumber?: number;
  symbols?: readonly CodeSymbolRange[];
}

// 起点にする識別子か import のパス。
export interface CodeSymbol {
  lineNumber: number;
  // 行の先頭からの位置。UTF-16 で数える。
  column: number;
  name: string;
}

export interface PointerPosition {
  x: number;
  y: number;
}

// 行番号のある行の、コードの部分。行番号の欄・削除行・行末に添えたものの上なら null。
export function findCodeCell(element: Element): { cell: Element; row: Element } | null {
  const cell = element.closest(`.${styles.sourceCode}`);
  const row = element.closest(`.${styles.sourceLine}`);
  if (
    !cell ||
    !row ||
    row.classList.contains(styles.diffDeleted) ||
    element.closest(`.${styles.sourceLineEnd}`)
  ) {
    return null;
  }
  return { cell, row };
}

// ポインタの下の識別子か import のパスと、その DOM の範囲。surface の子は lines と同じ順に並ぶ行。
export function locateSymbol(
  surface: Element,
  lines: readonly SurfaceLine[],
  { x, y }: PointerPosition,
): { symbol: CodeSymbol; range: Range } | null {
  const caret = document.caretPositionFromPoint(x, y);
  const pointed = document.elementFromPoint(x, y);
  const code = pointed && findCodeCell(pointed);
  if (!caret || !code || !code.cell.contains(caret.offsetNode)) {
    return null;
  }
  const line = lines[Array.prototype.indexOf.call(surface.children, code.row)];
  if (line?.lineNumber === undefined) {
    return null;
  }
  // 検索の強調などで要素が分かれていても、行の先頭からの文字数で数えれば位置はずれない。
  const before = document.createRange();
  before.setStart(code.cell, 0);
  before.setEnd(caret.offsetNode, caret.offset);
  const column = before.toString().length;
  const symbol = line.symbols?.find(({ start, end }) => start <= column && column <= end);
  const range = symbol && createTextRange(code.cell, symbol);
  // 行の余白を指していても、いちばん近い文字の位置が返る。実際に文字の上にあるかを確かめる。
  if (!symbol || !range || !isPointInRange(range, { x, y })) {
    return null;
  }
  return {
    symbol: { lineNumber: line.lineNumber, column: symbol.start, name: range.toString() },
    range,
  };
}

// root の中の文字を通しで数えた位置から、DOM の範囲を作る。
function createTextRange(root: Element, { start, end }: CodeSymbolRange): Range | null {
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let hasStart = false;
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent?.length ?? 0;
    if (!hasStart && start < offset + length) {
      range.setStart(node, start - offset);
      hasStart = true;
    }
    if (hasStart && end <= offset + length) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset += length;
  }
  return null;
}

function isPointInRange(range: Range, { x, y }: PointerPosition): boolean {
  return Array.from(range.getClientRects()).some(
    (rect) =>
      rect.left <= x &&
      x <= rect.right &&
      rect.top - LINE_GAP_PX <= y &&
      y <= rect.bottom + LINE_GAP_PX,
  );
}

export function isSameRange(a: Range | null, b: Range | null): boolean {
  if (!a || !b) {
    return a === b;
  }
  return (
    a.startContainer === b.startContainer &&
    a.startOffset === b.startOffset &&
    a.endContainer === b.endContainer &&
    a.endOffset === b.endOffset
  );
}
