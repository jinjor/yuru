import type { CodeSymbolRange } from "../codeSymbols";

const LINE_GAP_PX = 4;

export interface SurfaceClasses {
  code: string;
  line: string;
  lineEnd: string;
  deleted: string;
}

export interface SurfaceLine {
  lineNumber?: number;
  symbols?: readonly CodeSymbolRange[];
}

export interface CodeSymbol {
  lineNumber: number;
  utf16Column: number;
  name: string;
}

export interface PointerPosition {
  x: number;
  y: number;
}

export function findCodeCell(
  element: Element,
  classes: SurfaceClasses,
): { cell: Element; row: Element } | null {
  const cell = element.closest(`.${classes.code}`);
  const row = element.closest(`.${classes.line}`);
  if (
    !cell ||
    !row ||
    row.classList.contains(classes.deleted) ||
    element.closest(`.${classes.lineEnd}`)
  ) {
    return null;
  }
  return { cell, row };
}

export function locateSymbol(
  surface: Element,
  lines: readonly SurfaceLine[],
  { x, y }: PointerPosition,
  classes: SurfaceClasses,
): { symbol: CodeSymbol; range: Range } | null {
  const caret = document.caretPositionFromPoint(x, y);
  const pointed = document.elementFromPoint(x, y);
  const code = pointed && findCodeCell(pointed, classes);
  if (!caret || !code || !code.cell.contains(caret.offsetNode)) {
    return null;
  }
  const line = lines[Array.prototype.indexOf.call(surface.children, code.row)];
  if (line?.lineNumber === undefined) {
    return null;
  }
  const before = document.createRange();
  before.setStart(code.cell, 0);
  before.setEnd(caret.offsetNode, caret.offset);
  const column = before.toString().length;
  const symbol = line.symbols?.find(({ start, end }) => start <= column && column <= end);
  const range = symbol && createTextRange(code.cell, symbol);
  if (!symbol || !range || !isPointInRange(range, { x, y })) {
    return null;
  }
  return {
    symbol: { lineNumber: line.lineNumber, utf16Column: symbol.start, name: range.toString() },
    range,
  };
}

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
