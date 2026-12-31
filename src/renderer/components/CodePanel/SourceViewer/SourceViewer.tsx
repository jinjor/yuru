import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, ReactNode, Ref } from "react";
import type { ThemedToken } from "shiki";
import { CodeNavigationSurface, type CodeNavigationTarget } from "../CodeNavigationSurface";
import type { CodeSymbolRange } from "../codeSymbols";
import { FindBar, type FindState } from "../FindBar";
import { OverviewRuler, type OverviewRulerMark } from "../../../lib/OverviewRuler";
import type { ScrollTarget } from "../previewSelection";
import type { SurfaceClasses } from "../CodeNavigationSurface";
import styles from "./SourceViewer.module.css";

const SURFACE_CLASSES: SurfaceClasses = {
  code: styles.sourceCode,
  line: styles.sourceLine,
  lineEnd: styles.sourceLineEnd,
  deleted: styles.diffDeleted,
};

export interface SourceLine {
  tokens: ThemedToken[];
  lineNumber?: number;
  diff?: "added" | "deleted";
  symbols?: readonly CodeSymbolRange[];
}

const DIFF_CLASSES: Record<NonNullable<SourceLine["diff"]>, string> = {
  added: styles.diffAdded,
  deleted: styles.diffDeleted,
};

interface SourceViewerProps {
  lines: SourceLine[];
  scrollTarget: ScrollTarget;
  focusedLine?: number;
  onFocusLine?: (lineNumber: number) => void;
  focusedLineEnd?: ReactNode;
  navigationTarget?: CodeNavigationTarget;
}

export function SourceViewer({
  lines,
  scrollTarget,
  focusedLine,
  onFocusLine,
  focusedLineEnd,
  navigationTarget,
}: SourceViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [find, setFind] = useState<FindState | null>(null);
  const query = find?.query ?? "";
  const caseSensitive = find?.caseSensitive ?? false;
  const matches = useMemo(
    () => computeFindMatches(lines, query, caseSensitive),
    [lines, query, caseSensitive],
  );
  const matchesByLine = useMemo(() => groupMatchesByLine(matches), [matches]);
  const activeMatch = matches[Math.min(find?.activeIndex ?? 0, matches.length - 1)] ?? null;
  const activeMatchRef = useCallback((element: HTMLElement | null) => {
    element?.scrollIntoView({ block: "center" });
  }, []);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) {
      return;
    }
    const target = scrollTarget.line
      ? container.querySelector(`[data-line="${scrollTarget.line}"]`)
      : container.querySelector('[role="insertion"], [role="deletion"]');
    if (target) {
      target.scrollIntoView({ block: "center" });
      return;
    }
    container.scrollTop = 0;
    container.scrollLeft = 0;
  }, [lines, scrollTarget]);

  const markers = computeDiffMarkers(lines);

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    if (!onFocusLine || window.getSelection()?.isCollapsed === false) {
      return;
    }
    const lineElement = (event.target as Element).closest<HTMLElement>("[data-line]");
    const lineNumber = Number(lineElement?.dataset.line);
    if (lineNumber > 0) {
      onFocusLine(lineNumber);
    }
  };

  return (
    <div className={styles.sourceViewer}>
      <FindBar value={find} matchCount={matches.length} onChange={setFind} />
      <div ref={scrollRef} className={styles.sourceViewerScroll} role="code">
        <CodeNavigationSurface
          lines={lines}
          surfaceClasses={SURFACE_CLASSES}
          target={navigationTarget}
          scrollTarget={scrollTarget}
          onClick={handleClick}
        >
          {lines.map((line, index) => (
            <SourceLineRow
              key={index}
              line={line}
              highlighted={line.lineNumber === scrollTarget.line}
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
        </CodeNavigationSurface>
      </div>
      {markers.length > 0 && <OverviewRuler marks={markers} totalLines={lines.length} />}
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
      className={`${styles.sourceLine} ${line.diff ? DIFF_CLASSES[line.diff] : ""} ${highlighted ? styles.highlight : ""}`}
      data-line={line.lineNumber}
      role={line.lineNumber === undefined ? undefined : "group"}
      aria-label={line.lineNumber === undefined ? undefined : `Line ${line.lineNumber}`}
      aria-current={highlighted || undefined}
    >
      <span className={styles.sourceGutter}>{line.lineNumber ?? ""}</span>
      <span
        className={styles.sourceCode}
        role={
          line.diff === "added" ? "insertion" : line.diff === "deleted" ? "deletion" : undefined
        }
      >
        {renderLineTokens(line.tokens, findMatches, activeFindMatch, activeMatchRef)}
        {lineEnd && <span className={styles.sourceLineEnd}>{lineEnd}</span>}
        {line.tokens.length === 0 && "\n"}
      </span>
    </div>
  );
});

function computeFindMatches(
  lines: readonly SourceLine[],
  query: string,
  caseSensitive: boolean,
): FindMatch[] {
  if (query.length === 0) {
    return [];
  }
  const needle = caseSensitive ? query : query.toLowerCase();
  const matches: FindMatch[] = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const rawText = lines[lineIndex].tokens.map((token) => token.content).join("");
    const text = caseSensitive ? rawText : rawText.toLowerCase();
    let from = 0;
    while (from <= text.length - needle.length) {
      const found = text.indexOf(needle, from);
      if (found < 0) {
        break;
      }
      matches.push({ lineIndex, start: found, end: found + needle.length });
      from = found + needle.length;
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
    const isActiveHead = isActive && start === match.start;
    segments.push(
      <mark
        key={start}
        ref={isActiveHead ? activeMatchRef : undefined}
        className={`${styles.sourceFindMatch} ${isActive ? styles.active : ""}`}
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

function computeDiffMarkers(lines: SourceLine[]): OverviewRulerMark[] {
  const markers: OverviewRulerMark[] = [];

  for (let index = 0; index < lines.length; index++) {
    const diff = lines[index].diff;
    if (diff === undefined) {
      continue;
    }
    const last = markers[markers.length - 1];
    if (last && last.kind === diff && last.start + last.count === index) {
      last.count++;
    } else {
      markers.push({ start: index, count: 1, kind: diff });
    }
  }

  return markers;
}
