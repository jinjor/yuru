import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, Ref } from "react";
import { CaseSensitive } from "lucide-react";
import type {
  CodeSearchError,
  CodeSearchFileResult,
  CodeSearchMatch,
  CodeSearchRange,
} from "../../shared/code-search";
import type { UnexpectedError } from "../../shared/result";
import type { PreviewSelection } from "../preview/previewSelection";
import { IconButton } from "../lib/IconButton";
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
  const [caseSensitive, setCaseSensitive] = useState(false);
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
  const lastCompletedSearchRef = useRef<{ query: string; caseSensitive: boolean } | null>(null);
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
      lastCompletedSearchRef.current = null;
      return;
    }

    if (
      lastCompletedSearchRef.current?.query === query &&
      lastCompletedSearchRef.current.caseSensitive === caseSensitive
    ) {
      return;
    }

    const requestId = ++requestIdRef.current;
    const timeout = window.setTimeout(() => {
      void invoke("codeSearch:search", worktreeId, query, caseSensitive).then((searchResult) => {
        if (requestIdRef.current !== requestId) {
          return;
        }
        lastCompletedSearchRef.current = { query, caseSensitive };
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
  }, [query, caseSensitive, worktreeId]);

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

  const resetPendingSearch = (hasQuery: boolean): void => {
    requestIdRef.current += 1;
    void invoke("codeSearch:cancel", worktreeId);
    lastCompletedSearchRef.current = null;
    setSelectedIndex(0);
    setResult(null);
    setError(null);
    setIsSearching(hasQuery);
  };

  const handleQueryChange = (nextQuery: string): void => {
    resetPendingSearch(nextQuery.trim().length > 0);
    setQuery(nextQuery);
  };

  const handleToggleCaseSensitive = (): void => {
    const nextCaseSensitive = !caseSensitive;
    resetPendingSearch(query.trim().length > 0);
    setCaseSensitive(nextCaseSensitive);
    inputRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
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
      <CodeSearchInput
        caseSensitive={caseSensitive}
        inputRef={inputRef}
        onKeyDown={handleKeyDown}
        onQueryChange={handleQueryChange}
        onToggleCaseSensitive={handleToggleCaseSensitive}
        query={query}
      />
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

function CodeSearchInput({
  caseSensitive,
  inputRef,
  onKeyDown,
  onQueryChange,
  onToggleCaseSensitive,
  query,
}: {
  caseSensitive: boolean;
  inputRef: Ref<HTMLInputElement>;
  onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
  onQueryChange: (value: string) => void;
  onToggleCaseSensitive: () => void;
  query: string;
}) {
  return (
    <div className={styles.codeSearchInput}>
      <div className={styles.codeSearchInputBox}>
        <TextInput
          ref={inputRef}
          autoFocus
          className={styles.codeSearchInputField}
          onChange={onQueryChange}
          onKeyDown={onKeyDown}
          placeholder="Search code"
          value={query}
        />
        <IconButton
          size="sm"
          className={styles.caseSensitiveToggle}
          pressed={caseSensitive}
          onClick={onToggleCaseSensitive}
          label="Match case"
        >
          <CaseSensitive size={15} />
        </IconButton>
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
  return (
    <div
      className={`${styles.codeSearchStatus} ${error ? styles.error : ""}`}
      role="status"
      aria-label="Search status"
    >
      {error ?? describeSearch({ isSearching, matchCount, query, truncated, limit })}
    </div>
  );
}

function describeSearch({
  isSearching,
  matchCount,
  query,
  truncated,
  limit,
}: {
  isSearching: boolean;
  matchCount: number;
  query: string;
  truncated: boolean;
  limit: number;
}): string {
  if (query.trim().length === 0) {
    return "No query";
  }
  if (isSearching) {
    return "Searching...";
  }
  if (matchCount === 0) {
    return "No results";
  }
  return truncated ? `Showing first ${limit} matches` : `${matchCount} matches`;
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
