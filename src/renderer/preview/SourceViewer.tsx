import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, ReactNode, Ref } from "react";
import type { ThemedToken } from "shiki";
import { FindBar, type FindState } from "./FindBar";

export interface SourceLine {
  tokens: ThemedToken[];
  lineNumber?: number;
  // 差分の表示で、追加・削除された行。
  diff?: "added" | "deleted";
}

interface SourceViewerProps {
  lines: SourceLine[];
  className?: string;
  scrollToLine?: number;
  // クリックで動く行 (表示側の行番号)。行指定で開いた行の強調表示 (scrollToLine) とは別に持ち、
  // 見た目は focusedLineEnd だけで表す。
  focusedLine?: number;
  onFocusLine?: (lineNumber: number) => void;
  // フォーカス行の行末に出す内容。
  focusedLineEnd?: ReactNode;
}

export function SourceViewer({
  lines,
  className,
  scrollToLine,
  focusedLine,
  onFocusLine,
  focusedLineEnd,
}: SourceViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState<FindState | null>(null);
  const query = find?.query ?? "";
  const matches = useMemo(() => computeFindMatches(lines, query), [lines, query]);
  const matchesByLine = useMemo(() => groupMatchesByLine(matches), [matches]);
  const activeMatch = matches[Math.min(find?.activeIndex ?? 0, matches.length - 1)] ?? null;
  // Attached to the active match span. Stable identity, so it fires only when
  // the active highlight moves to a different element, scrolling it into view.
  const activeMatchRef = useCallback((element: HTMLElement | null) => {
    element?.scrollIntoView({ block: "center" });
  }, []);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    // When a specific line is requested, scroll to it. Otherwise scroll to the
    // first changed line so a diff is visible without manual scrolling. With no
    // target (e.g. an unchanged file), reset to the top.
    const target = scrollToLine
      ? container.querySelector(`[data-line="${scrollToLine}"]`)
      : container.querySelector(".diff-added, .diff-deleted");
    if (target) {
      target.scrollIntoView({ block: "center" });
      return;
    }
    container.scrollTop = 0;
    container.scrollLeft = 0;
  }, [lines, scrollToLine]);

  const markers = computeDiffMarkers(lines);

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    // 文字列の選択を終えたときのクリックでは、フォーカスを動かさない。
    if (!onFocusLine || window.getSelection()?.isCollapsed === false) {
      return;
    }
    // 行番号を持たない行 (削除行) は data-line を持たないので、フォーカスできない。
    const lineElement = (event.target as Element).closest<HTMLElement>("[data-line]");
    const lineNumber = Number(lineElement?.dataset.line);
    if (lineNumber > 0) {
      onFocusLine(lineNumber);
    }
  };

  return (
    <div className="source-viewer-wrap">
      <FindBar value={find} matchCount={matches.length} onChange={setFind} />
      <div ref={scrollRef} className={`source-viewer ${className ?? ""}`} role="code">
        <div className="source-viewer-content" onClick={handleClick}>
          {lines.map((line, index) => (
            <SourceLineRow
              key={index}
              line={line}
              highlighted={line.lineNumber === scrollToLine}
              lineEnd={
                line.lineNumber !== undefined && line.lineNumber === focusedLine
                  ? focusedLineEnd
                  : null
              }
              findMatches={matchesByLine.get(index)}
              activeFindMatch={activeMatch?.lineIndex === index ? activeMatch : null}
              activeMatchRef={activeMatchRef}
            />
          ))}
        </div>
      </div>
      {markers.length > 0 && (
        <div className="diff-overview-ruler" aria-hidden="true">
          {markers.map((marker, index) => (
            <span
              key={index}
              className={`diff-overview-mark diff-${marker.diff}`}
              style={{
                top: `${(marker.start / lines.length) * 100}%`,
                height: `${(marker.count / lines.length) * 100}%`,
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

interface FindMatch {
  lineIndex: number;
  start: number;
  end: number;
}

interface SourceLineRowProps {
  line: SourceLine;
  highlighted: boolean;
  lineEnd: ReactNode;
  findMatches: readonly FindMatch[] | undefined;
  activeFindMatch: FindMatch | null;
  activeMatchRef: Ref<HTMLElement>;
}

// フォーカス行が動くたびに全行を描き直さないよう、props が変わった行だけ描き直す。
const SourceLineRow = memo(function SourceLineRow({
  line,
  highlighted,
  lineEnd,
  findMatches,
  activeFindMatch,
  activeMatchRef,
}: SourceLineRowProps) {
  return (
    <div
      className={`source-line ${line.diff ? `diff-${line.diff}` : ""} ${highlighted ? "highlight" : ""}`}
      data-line={line.lineNumber}
      role={line.lineNumber === undefined ? undefined : "group"}
      aria-label={line.lineNumber === undefined ? undefined : `Line ${line.lineNumber}`}
      aria-current={highlighted || undefined}
    >
      <span className="source-gutter">{line.lineNumber ?? ""}</span>
      <span
        className="source-code"
        role={
          line.diff === "added" ? "insertion" : line.diff === "deleted" ? "deletion" : undefined
        }
      >
        {renderLineTokens(line.tokens, findMatches, activeFindMatch, activeMatchRef)}
        {lineEnd}
        {line.tokens.length === 0 && "\n"}
      </span>
    </div>
  );
});

function computeFindMatches(lines: readonly SourceLine[], query: string): FindMatch[] {
  if (query.length === 0) {
    return [];
  }
  const loweredQuery = query.toLowerCase();
  const matches: FindMatch[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const text = lines[lineIndex].tokens
      .map((token) => token.content)
      .join("")
      .toLowerCase();
    let from = 0;
    while (from <= text.length - loweredQuery.length) {
      const found = text.indexOf(loweredQuery, from);
      if (found < 0) {
        break;
      }
      matches.push({ lineIndex, start: found, end: found + loweredQuery.length });
      from = found + loweredQuery.length;
    }
  }
  return matches;
}

function groupMatchesByLine(matches: readonly FindMatch[]): Map<number, FindMatch[]> {
  const byLine = new Map<number, FindMatch[]>();
  for (const match of matches) {
    const lineMatches = byLine.get(match.lineIndex);
    if (lineMatches) {
      lineMatches.push(match);
    } else {
      byLine.set(match.lineIndex, [match]);
    }
  }
  return byLine;
}

function renderLineTokens(
  tokens: ThemedToken[],
  lineMatches: readonly FindMatch[] | undefined,
  activeMatch: FindMatch | null,
  activeMatchRef: Ref<HTMLElement>,
): ReactNode {
  if (!lineMatches || lineMatches.length === 0) {
    return tokens.map((token, tokenIndex) => (
      <span key={tokenIndex} style={{ color: token.color }}>
        {token.content}
      </span>
    ));
  }

  const nodes: ReactNode[] = [];
  let tokenStart = 0;
  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex++) {
    const token = tokens[tokenIndex];
    nodes.push(
      renderTokenWithMatches(
        token,
        tokenIndex,
        tokenStart,
        lineMatches,
        activeMatch,
        activeMatchRef,
      ),
    );
    tokenStart += token.content.length;
  }
  return nodes;
}

function renderTokenWithMatches(
  token: ThemedToken,
  tokenIndex: number,
  tokenStart: number,
  lineMatches: readonly FindMatch[],
  activeMatch: FindMatch | null,
  activeMatchRef: Ref<HTMLElement>,
): ReactNode {
  const tokenEnd = tokenStart + token.content.length;
  const segments: ReactNode[] = [];
  let cursor = tokenStart;
  for (const match of lineMatches) {
    const start = Math.max(match.start, cursor);
    const end = Math.min(match.end, tokenEnd);
    if (end <= start) {
      continue;
    }
    if (start > cursor) {
      segments.push(token.content.slice(cursor - tokenStart, start - tokenStart));
    }
    const isActive = match === activeMatch;
    // A match spanning token boundaries renders as multiple segments; attach
    // the scroll ref only to the first one so scrollIntoView fires once.
    const isActiveHead = isActive && start === match.start;
    segments.push(
      <mark
        key={start}
        ref={isActiveHead ? activeMatchRef : undefined}
        className={`source-find-match ${isActive ? "active" : ""}`}
        aria-current={isActive || undefined}
      >
        {token.content.slice(start - tokenStart, end - tokenStart)}
      </mark>,
    );
    cursor = end;
  }
  if (cursor < tokenEnd) {
    segments.push(token.content.slice(cursor - tokenStart));
  }
  return (
    <span key={tokenIndex} style={{ color: token.color }}>
      {segments}
    </span>
  );
}

interface DiffMarker {
  start: number;
  count: number;
  diff: "added" | "deleted";
}

function computeDiffMarkers(lines: SourceLine[]): DiffMarker[] {
  const markers: DiffMarker[] = [];

  for (let index = 0; index < lines.length; index++) {
    const diff = lines[index].diff;
    if (diff === undefined) {
      continue;
    }
    const last = markers[markers.length - 1];
    if (last && last.diff === diff && last.start + last.count === index) {
      last.count++;
    } else {
      markers.push({ start: index, count: 1, diff });
    }
  }

  return markers;
}
