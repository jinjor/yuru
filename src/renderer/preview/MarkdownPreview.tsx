import { type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Highlighter } from "shiki";
import { FindBar, type FindState } from "./FindBar";
import type { DiffHunk } from "./diffHunks";
import { getHighlighter } from "./highlight";
import { findTextRanges } from "./markdownFind";
import { renderMarkdown } from "./markdownRender";
import { invoke } from "../lib/ipc";
import styles from "./MarkdownPreview.module.css";

// CSS Custom Highlight API に登録する名前。MarkdownPreview.module.css の ::highlight() と対で使う。
const matchHighlightName = "markdown-find";
const activeMatchHighlightName = "markdown-find-active";

interface MarkdownPreviewProps {
  content: string;
  // 現在の内容と元の内容の差分。追加された行を含むブロックと削除箇所に印を付けるのに使う。
  hunks: readonly DiffHunk[];
}

export function MarkdownPreview({ content, hunks }: MarkdownPreviewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const highlighter = useHighlighter();
  // 内容が同じ間は同じオブジェクトを渡す。React は渡されたオブジェクトが変わるたびに innerHTML を
  // 入れ直すので、毎回作ると検索が作った Range (テキストノードを指す) が毎描画で壊れる。
  const renderedHtml = useMemo(
    () => ({ __html: renderMarkdown(content, hunks, highlighter) }),
    [content, hunks, highlighter],
  );
  const [find, setFind] = useState<FindState | null>(null);
  const [matches, setMatches] = useState<Range[]>([]);
  const query = find?.query ?? "";
  const caseSensitive = find?.caseSensitive ?? false;
  const activeMatch = matches[Math.min(find?.activeIndex ?? 0, matches.length - 1)] ?? null;

  // 描画後の DOM から Range を作るので、innerHTML が差し替わったら (= renderedHtml が
  // 変わったら) 前の Range は無効になる。描画のたびに探し直す。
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
    // マッチ数だけ引数を並べる new Highlight(...matches) は、一致が数万件あると
    // 引数の上限を超えて落ちる。1 件ずつ足す。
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
    // 選択中のマッチは全体の塗りと重なるので、そちらより優先して塗る。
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
    // Range には scrollIntoView がないので、スクロール量を出して中央に寄せる。
    const rect = activeMatch.getBoundingClientRect();
    const containerRect = container.getBoundingClientRect();
    container.scrollTop +=
      rect.top - containerRect.top - (container.clientHeight - rect.height) / 2;
  }, [activeMatch]);

  // リンクは BrowserWindow をその URL に遷移させてアプリを壊すので、既定の遷移を必ず止める。
  // 開けるスキーム (http/https/chrome) だけ OS 側のブラウザに渡す。相対リンクやアンカーは
  // 遷移を止めるだけにする。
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
    // 外部で開いてよいスキームかは main が判断する。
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

// コードブロックのハイライトに使う shiki。読み込みは動的 import なので、終わるまでは null を
// 返す (その間コードブロックは色無しで出る)。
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
