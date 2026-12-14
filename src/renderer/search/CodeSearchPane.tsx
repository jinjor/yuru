import { useEffect, useMemo, useRef, useState } from "react";
import type {
  CodeSearchError,
  CodeSearchFileResult,
  CodeSearchMatch,
  CodeSearchRange,
} from "../../shared/code-search";
import type { UnexpectedError } from "../../shared/result";
import type { PreviewSelection } from "../preview/previewSelection";
import { TextInput } from "../lib/TextInput";
import { invoke } from "../lib/ipc";
import styles from "./CodeSearchPane.module.css";

interface CodeSearchPaneProps {
  focusRequest: number;
  narrow: boolean;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  previewSelection: PreviewSelection | null;
  worktreeId: string;
}

interface FlatSearchMatch {
  index: number;
  file: CodeSearchFileResult;
  match: CodeSearchMatch;
}

interface IndexedSearchFile {
  file: CodeSearchFileResult;
  matches: Array<{
    index: number;
    match: CodeSearchMatch;
  }>;
}

interface SearchRows {
  files: IndexedSearchFile[];
  flatMatches: FlatSearchMatch[];
}

const SEARCH_DEBOUNCE_MS = 250;

function formatCodeSearchError(error: CodeSearchError | UnexpectedError): string {
  switch (error.kind) {
    case "worktree-unavailable":
      return "Selected worktree is no longer available.";
    case "search-failed":
    case "unexpected":
      return error.detail ?? error.message;
  }
}

export function CodeSearchPane({
  focusRequest,
  narrow,
  onPreviewSelectionChange,
  previewSelection,
  worktreeId,
}: CodeSearchPaneProps) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{
    files: CodeSearchFileResult[];
    matchCount: number;
    truncated: boolean;
    limit: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const requestIdRef = useRef(0);
  // 直近に検索が完了した (成功・失敗を問わない) query。タブを離れて戻ると Activity の
  // 再 mount でこの effect も再実行されるが、query 自体が変わっていなければ検索結果は
  // VSCode などと同じ「取得した時点のスナップショット」として扱い、取り直さない。
  // debounce 中に離脱してキャンセルされた場合は完了扱いにしないので、戻った時に
  // 未完了だった検索がちゃんと走る。
  const lastCompletedQueryRef = useRef<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const searchRows = useMemo(() => {
    if (!result) {
      return { files: [], flatMatches: [] } satisfies SearchRows;
    }
    let index = 0;
    const flatMatches: FlatSearchMatch[] = [];
    const files = result.files.map((file) => {
      const matches = file.matches.map((match) => {
        const indexedMatch = { index, match };
        flatMatches.push({ index, file, match });
        index++;
        return indexedMatch;
      });
      return { file, matches };
    });
    return { files, flatMatches } satisfies SearchRows;
  }, [result]);
  const flatMatches = searchRows.flatMatches;

  useEffect(() => {
    inputRef.current?.focus();
  }, [focusRequest]);

  useEffect(() => {
    if (query.trim().length === 0) {
      lastCompletedQueryRef.current = null;
      return;
    }

    if (lastCompletedQueryRef.current === query) {
      return;
    }

    const requestId = ++requestIdRef.current;
    const timeout = window.setTimeout(() => {
      void invoke("codeSearch:search", worktreeId, query).then((searchResult) => {
        if (requestIdRef.current !== requestId) {
          return;
        }
        lastCompletedQueryRef.current = query;
        setIsSearching(false);
        setSelectedIndex(0);
        if (searchResult.ok) {
          setResult(searchResult.data);
          setError(null);
        } else {
          setResult(null);
          setError(formatCodeSearchError(searchResult.error));
        }
      });
    }, SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timeout);
    };
  }, [query, worktreeId]);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
      void invoke("codeSearch:cancel", worktreeId);
    };
  }, [worktreeId]);

  useEffect(() => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    const selectedEl = list.querySelector<HTMLElement>(
      `[data-code-search-index="${selectedIndex}"]`,
    );
    selectedEl?.scrollIntoView({ block: "nearest" });
  }, [selectedIndex]);

  const openSelectedMatch = (): void => {
    const selected = flatMatches[selectedIndex];
    if (!selected) {
      return;
    }
    onPreviewSelectionChange({
      path: selected.file.path,
      line: selected.match.lineNumber,
    });
  };

  const handleQueryChange = (nextQuery: string): void => {
    // effect cleanup は描画後なので、大量の直前結果を再描画してからではキャンセルが遅い。
    // 入力イベントの時点で古い検索リクエストと結果を無効にして、rg もすぐ停止する。
    requestIdRef.current += 1;
    void invoke("codeSearch:cancel", worktreeId);
    // ここで result/error を空にするので、後段の effect が「この query は完了済み」と
    // 誤判定しないよう完了記録も一緒に捨てる (打ち直して同じ文字列に戻るケースの対策)。
    lastCompletedQueryRef.current = null;
    setQuery(nextQuery);
    setSelectedIndex(0);
    setResult(null);
    setError(null);
    setIsSearching(nextQuery.trim().length > 0);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((prev) => Math.min(prev + 1, Math.max(flatMatches.length - 1, 0)));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((prev) => Math.max(prev - 1, 0));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      openSelectedMatch();
    }
  };

  return (
    <div
      className={`${styles.codeSearchPane}${narrow ? ` ${styles.narrow}` : ""}`}
      role="search"
      aria-label="Code search"
    >
      <div className={styles.codeSearchInputWrap}>
        <TextInput
          ref={inputRef}
          autoFocus
          onChange={handleQueryChange}
          onKeyDown={handleKeyDown}
          placeholder="Search code"
          value={query}
        />
      </div>
      <CodeSearchStatus
        error={error}
        isSearching={isSearching}
        matchCount={result?.matchCount ?? 0}
        query={query}
        truncated={result?.truncated ?? false}
        limit={result?.limit ?? 0}
      />
      <div className={styles.codeSearchResults} ref={listRef} role="listbox" aria-label="Matches">
        {searchRows.files.map(({ file, matches }) => (
          <CodeSearchFileGroup
            key={file.path}
            file={file}
            matches={matches}
            onMatchClick={(match) => {
              onPreviewSelectionChange({ path: file.path, line: match.lineNumber });
            }}
            onMatchHover={(index) => setSelectedIndex(index)}
            previewSelection={previewSelection}
            selectedIndex={selectedIndex}
            worktreeId={worktreeId}
          />
        ))}
      </div>
    </div>
  );
}

function CodeSearchStatus({
  error,
  isSearching,
  matchCount,
  query,
  truncated,
  limit,
}: {
  error: string | null;
  isSearching: boolean;
  matchCount: number;
  query: string;
  truncated: boolean;
  limit: number;
}) {
  const trimmedQuery = query.trim();
  if (error) {
    return (
      <div className={`${styles.codeSearchStatus} ${styles.error}`} role="status">
        {error}
      </div>
    );
  }
  if (trimmedQuery.length === 0) {
    return (
      <div className={styles.codeSearchStatus} role="status">
        No query
      </div>
    );
  }
  if (isSearching) {
    return (
      <div className={styles.codeSearchStatus} role="status">
        Searching...
      </div>
    );
  }
  if (matchCount === 0) {
    return (
      <div className={styles.codeSearchStatus} role="status">
        No results
      </div>
    );
  }
  return (
    <div className={styles.codeSearchStatus} role="status">
      {truncated ? `Showing first ${limit} matches` : `${matchCount} matches`}
    </div>
  );
}

function CodeSearchFileGroup({
  file,
  matches,
  onMatchClick,
  onMatchHover,
  previewSelection,
  selectedIndex,
  worktreeId,
}: {
  file: CodeSearchFileResult;
  matches: IndexedSearchFile["matches"];
  onMatchClick: (match: CodeSearchMatch) => void;
  onMatchHover: (index: number) => void;
  previewSelection: PreviewSelection | null;
  selectedIndex: number;
  worktreeId: string;
}) {
  return (
    <section className={styles.codeSearchFileGroup} role="group" aria-label={file.path}>
      <div
        className={styles.codeSearchFileHeader}
        title={file.path}
        onContextMenu={(event) => {
          event.preventDefault();
          void invoke("worktreeFiles:showPathMenu", worktreeId, file.path);
        }}
      >
        <span className={styles.codeSearchFileName}>{basename(file.path)}</span>
        <span className={styles.codeSearchFileDir}>{dirname(file.path)}</span>
        <span className={styles.codeSearchFileCount}>{file.matches.length}</span>
      </div>
      {matches.map(({ index, match }) => (
        <div
          key={`${file.path}:${match.lineNumber}:${index}`}
          className={`${styles.codeSearchMatchRow} ${selectedIndex === index ? styles.selected : ""} ${
            previewSelection?.path === file.path && previewSelection?.line === match.lineNumber
              ? styles.previewed
              : ""
          }`}
          data-code-search-index={index}
          role="option"
          aria-selected={selectedIndex === index}
          onClick={() => onMatchClick(match)}
          onMouseMove={() => onMatchHover(index)}
        >
          <span className={styles.codeSearchLine}>
            {renderHighlightedLine(match.line, match.ranges)}
          </span>
        </div>
      ))}
    </section>
  );
}

function renderHighlightedLine(line: string, ranges: CodeSearchRange[]): React.ReactNode {
  if (ranges.length === 0) {
    return line || " ";
  }

  const parts: React.ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      parts.push(line.slice(cursor, range.start));
    }
    parts.push(
      <span key={index} className={styles.codeSearchHighlight}>
        {line.slice(range.start, range.end)}
      </span>,
    );
    cursor = range.end;
  });
  if (cursor < line.length) {
    parts.push(line.slice(cursor));
  }
  return parts.length > 0 ? parts : " ";
}

function basename(filePath: string): string {
  const index = filePath.lastIndexOf("/");
  return index >= 0 ? filePath.slice(index + 1) : filePath;
}

function dirname(filePath: string): string {
  const index = filePath.lastIndexOf("/");
  return index >= 0 ? filePath.slice(0, index) : "";
}
