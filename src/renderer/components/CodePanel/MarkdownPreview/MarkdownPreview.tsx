import { type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Highlighter } from "shiki";
import { FindBar, type FindState } from "../FindBar";
import { getHighlighter } from "../highlight";
import { findTextRanges } from "./markdownFind";
import { renderMarkdown } from "./markdownRender";
import { invoke } from "../../../lib/ipc";
import styles from "./MarkdownPreview.module.css";

const matchHighlightName = "markdown-find";
const activeMatchHighlightName = "markdown-find-active";

interface MarkdownPreviewProps {
  content: string;
}

export function MarkdownPreview({ content }: MarkdownPreviewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const highlighter = useHighlighter();
  const renderedHtml = useMemo(
    () => ({ __html: renderMarkdown(content, highlighter) }),
    [content, highlighter],
  );
  const [find, setFind] = useState<FindState | null>(null);
  const [matches, setMatches] = useState<Range[]>([]);
  const query = find?.query ?? "";
  const caseSensitive = find?.caseSensitive ?? false;
  const activeMatch = matches[Math.min(find?.activeIndex ?? 0, matches.length - 1)] ?? null;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) {
      return;
    }
    setMatches(findTextRanges(body, query, caseSensitive));
  }, [renderedHtml, query, caseSensitive]);

  useEffect(() => {
    if (matches.length === 0) {
      return;
    }
    const highlight = new Highlight();
    for (const match of matches) {
      highlight.add(match);
    }
    CSS.highlights.set(matchHighlightName, highlight);
    return () => {
      CSS.highlights.delete(matchHighlightName);
    };
  }, [matches]);

  useEffect(() => {
    if (activeMatch === null) {
      return;
    }
    const highlight = new Highlight(activeMatch);
    highlight.priority = 1;
    CSS.highlights.set(activeMatchHighlightName, highlight);
    return () => {
      CSS.highlights.delete(activeMatchHighlightName);
    };
  }, [activeMatch]);

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || activeMatch === null) {
      return;
    }
    const rect = activeMatch.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    container.scrollTop +=
      rect.top - containerRect.top - (container.clientHeight - rect.height) / 2;
  }, [activeMatch]);

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    const anchor = (event.target as HTMLElement).closest("a");
    if (!anchor) {
      return;
    }
    event.preventDefault();
    const href = anchor.getAttribute("href");
    if (!href || !URL.canParse(href)) {
      return;
    }
    void invoke("externalUrl:open", new URL(href).toString());
  };

  return (
    <div className={styles.markdownPreview}>
      <FindBar value={find} matchCount={matches.length} onChange={setFind} />
      <div
        ref={scrollRef}
        className={styles.markdownPreviewScroll}
        role="document"
        aria-label="Markdown preview"
        onClick={handleClick}
      >
        <div
          ref={bodyRef}
          className={styles.markdownPreviewBody}
          dangerouslySetInnerHTML={renderedHtml}
        />
      </div>
    </div>
  );
}

function useHighlighter(): Highlighter | null {
  const [highlighter, setHighlighter] = useState<Highlighter | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getHighlighter().then((loaded) => {
      if (!cancelled) {
        setHighlighter(loaded);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  return highlighter;
}
