import { useMemo, useState } from "react";
import { X } from "lucide-react";
import type { CodeReferences, CodeReferencesError } from "../../shared/code-navigation";
import type { UnexpectedError } from "../../shared/result";
import { EmptyState } from "../lib/EmptyState";
import { IconButton } from "../lib/IconButton";
import { MatchFileGroup } from "./MatchFileGroup";
import styles from "./ReferencesPane.module.css";

export type ReferencesLoad =
  | { status: "loading" }
  | { status: "ready"; references: CodeReferences }
  | { status: "failed"; error: CodeReferencesError | UnexpectedError };

interface ReferencesPaneProps {
  load: ReferencesLoad;
  narrow: boolean;
  onClose: () => void;
  onOpenLocation: (path: string, line: number) => void;
  symbolName: string;
  worktreeId: string;
}

// 1 つのシンボルの参照の一覧。項目を開いても閉じず、続けて辿れるようにする。
export function ReferencesPane({
  load,
  narrow,
  onClose,
  onOpenLocation,
  symbolName,
  worktreeId,
}: ReferencesPaneProps) {
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const files = useMemo(() => {
    let index = 0;
    return (load.status === "ready" ? load.references.files : []).map((file) => ({
      path: file.path,
      matches: file.matches.map((match) => ({ index: index++, match })),
    }));
  }, [load]);

  return (
    <section className={styles.referencesPane} aria-label="References">
      <div className={styles.referencesHeader}>
        <span className={styles.referencesTitle}>References</span>
        <span className={styles.referencesSymbol} title={symbolName}>
          {symbolName}
        </span>
        <IconButton size="sm" label="Close references" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>
      <div
        className={`${styles.referencesStatus} ${load.status === "failed" ? styles.failed : ""}`}
        role="status"
        aria-label="References status"
      >
        {describeLoad(load)}
      </div>
      {load.status === "ready" && files.length > 0 ? (
        <div className={styles.referencesList} role="listbox" aria-label="References">
          {files.map(({ path, matches }) => (
            <MatchFileGroup
              key={path}
              filePath={path}
              matches={matches}
              narrow={narrow}
              onMatchClick={({ index, match }) => {
                setSelectedIndex(index);
                onOpenLocation(path, match.lineNumber);
              }}
              selectedIndex={selectedIndex}
              showLineNumbers
              worktreeId={worktreeId}
            />
          ))}
        </div>
      ) : (
        load.status === "loading" && <EmptyState>Loading...</EmptyState>
      )}
    </section>
  );
}

function describeLoad(load: ReferencesLoad): string {
  switch (load.status) {
    case "loading":
      return "Finding references...";
    case "failed":
      return describeError(load.error);
    case "ready": {
      const { referenceCount, truncated } = load.references;
      const count = `${referenceCount} ${referenceCount === 1 ? "reference" : "references"}`;
      if (truncated) {
        return `Showing partial results (${count})`;
      }
      return referenceCount === 0 ? "No references" : count;
    }
  }
}

function describeError(error: CodeReferencesError | UnexpectedError): string {
  switch (error.kind) {
    case "worktree-unavailable":
      return "Selected worktree is no longer available.";
    case "interrupted":
      return "Interrupted by another analysis. Run Find References again.";
    case "analysis-failed":
    case "unexpected":
      return `Failed to find references: ${error.detail ?? error.message}`;
  }
}
