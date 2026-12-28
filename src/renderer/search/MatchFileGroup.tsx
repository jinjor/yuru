import type { ReactNode } from "react";
import type { CodeSearchMatch, CodeSearchRange } from "../../shared/code-search";
import type { PreviewSelection } from "../preview/previewSelection";
import { invoke } from "../lib/ipc";
import styles from "./MatchFileGroup.module.css";

// 一覧の 1 行。index は、ファイルをまたいで上から数えた位置。
export interface IndexedMatch {
  index: number;
  match: CodeSearchMatch;
}

interface MatchFileGroupProps {
  filePath: string;
  matches: readonly IndexedMatch[];
  // 狭くてディレクトリを出せない。
  narrow: boolean;
  onMatchClick: (match: IndexedMatch) => void;
  onMatchHover?: (match: IndexedMatch) => void;
  // 渡すと、開いている行の項目を目立たせる。
  previewSelection?: PreviewSelection | null;
  selectedIndex: number | null;
  showLineNumbers?: boolean;
  worktreeId: string;
}

// 1 つのファイルの中で見つかった箇所。ファイル名の下に、行の抜粋を並べる。
export function MatchFileGroup({
  filePath,
  matches,
  narrow,
  onMatchClick,
  onMatchHover,
  previewSelection,
  selectedIndex,
  showLineNumbers = false,
  worktreeId,
}: MatchFileGroupProps) {
  return (
    <section
      className={`${styles.matchFileGroup}${narrow ? ` ${styles.narrow}` : ""}`}
      role="group"
      aria-label={filePath}
    >
      <div
        className={styles.matchFileHeader}
        title={filePath}
        onContextMenu={(event) => {
          event.preventDefault();
          void invoke("worktreeFiles:showPathMenu", worktreeId, filePath);
        }}
      >
        <span className={styles.matchFileName}>{basename(filePath)}</span>
        <span className={styles.matchFileDir}>{dirname(filePath)}</span>
        <span className={styles.matchFileCount}>{matches.length}</span>
      </div>
      {matches.map((indexedMatch) => {
        const { index, match } = indexedMatch;
        return (
          <div
            key={index}
            className={`${styles.matchRow} ${selectedIndex === index ? styles.selected : ""} ${
              previewSelection?.path === filePath && previewSelection?.line === match.lineNumber
                ? styles.previewed
                : ""
            }`}
            role="option"
            aria-selected={selectedIndex === index}
            onClick={() => onMatchClick(indexedMatch)}
            onMouseMove={onMatchHover && (() => onMatchHover(indexedMatch))}
          >
            {showLineNumbers && <span className={styles.matchLineNumber}>{match.lineNumber}</span>}
            <span className={styles.matchLine}>
              {renderHighlightedLine(match.line, match.ranges)}
            </span>
          </div>
        );
      })}
    </section>
  );
}

function renderHighlightedLine(line: string, ranges: CodeSearchRange[]): ReactNode {
  if (ranges.length === 0) {
    return line || " ";
  }

  const parts: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((range, index) => {
    if (range.start > cursor) {
      parts.push(line.slice(cursor, range.start));
    }
    parts.push(
      <span key={index} className={styles.matchHighlight}>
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
