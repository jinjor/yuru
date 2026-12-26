import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import type { GitDiffScope, GitFileStatus, WorktreeGitState } from "../../shared/changes";
import { isTestFile } from "../files/testFile";
import type { PreviewSelection } from "../preview/previewSelection";
import { statusColor, statusLabel } from "../lib/gitStatus";
import { LineStatLabel } from "../lib/LineStatLabel";
import { buildChangeSections, type ChangeSection } from "./changes";
import { EmptyState } from "../lib/EmptyState";
import { beginPastePathDrag, endPastePathDrag } from "../lib/fileDrag";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import styles from "./ChangesPane.module.css";

interface ChangesPaneProps {
  gitState: WorktreeGitState;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  // ターミナルへドロップしたときに貼るパスの頭。session は repo のルートで動くので、
  // worktree の相対パスの前に repo のルートから worktree までのパスを付ける。
  pastePathBase: string;
  previewSelection: PreviewSelection | null;
  worktreeId: string;
}

export function ChangesPane({
  gitState,
  onPreviewSelectionChange,
  pastePathBase,
  previewSelection,
  worktreeId,
}: ChangesPaneProps) {
  const { committedChanges } = gitState;
  const [isCommittedExpanded, setIsCommittedExpanded] = useState(false);
  const noBaseLabelId = useId();
  const reviewState = useLive("review:state", worktreeId).value ?? null;
  const withReviewed = (scope: GitDiffScope, files: readonly GitFileStatus[]) =>
    files.map((file) => ({
      ...file,
      reviewed: reviewState?.[scope].includes(file.path) ?? false,
    }));
  const sections = buildChangeSections({
    conflictedFiles: gitState.conflictedFiles,
    committedFiles: withReviewed(
      "committed",
      committedChanges?.kind === "ready" ? committedChanges.files : [],
    ),
    stagedFiles: withReviewed("staged", gitState.stagedFiles),
    unstagedFiles: withReviewed("unstaged", gitState.unstagedFiles),
  });
  const conflictedSection = sections.find((section) => section.key === "conflicted");
  const regularSections = sections.filter((section) => section.key !== "conflicted");
  const showsNoBase = committedChanges?.kind === "no-base";

  if (sections.length === 0 && !showsNoBase) {
    return (
      <div className={styles.changesPane}>
        <EmptyState>No changes</EmptyState>
      </div>
    );
  }

  // 選んだファイルをプレビューに開く一覧。git の段ごとのまとまりを group にする。
  return (
    <div className={styles.changesPane} role="listbox" aria-label="Changed files">
      {conflictedSection && (
        <ChangeSectionView
          section={conflictedSection}
          onPreviewSelectionChange={onPreviewSelectionChange}
          pastePathBase={pastePathBase}
          previewSelection={previewSelection}
          worktreeId={worktreeId}
        />
      )}
      {showsNoBase && (
        <section className={styles.changeSectionView} role="group" aria-labelledby={noBaseLabelId}>
          <div className={styles.changeSectionViewHeader} role="heading" aria-level={3}>
            <span id={noBaseLabelId}>Committed</span>
          </div>
          <div className={styles.changeSectionViewNoBase}>Base branch is unknown.</div>
        </section>
      )}
      {regularSections.map((section) => (
        <ChangeSectionView
          key={section.key}
          section={section}
          baseBranch={committedChanges?.kind === "ready" ? committedChanges.baseBranch : undefined}
          expanded={section.key !== "committed" || isCommittedExpanded}
          onExpandedChange={section.key === "committed" ? setIsCommittedExpanded : undefined}
          onPreviewSelectionChange={onPreviewSelectionChange}
          pastePathBase={pastePathBase}
          previewSelection={previewSelection}
          worktreeId={worktreeId}
        />
      ))}
    </div>
  );
}

function ChangeSectionView({
  section,
  baseBranch,
  expanded = true,
  onExpandedChange,
  onPreviewSelectionChange,
  pastePathBase,
  previewSelection,
  worktreeId,
}: {
  section: ChangeSection;
  baseBranch?: string;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  pastePathBase: string;
  previewSelection: PreviewSelection | null;
  worktreeId: string;
}) {
  // conflicted file は staged/unstaged の diff が成立しないため、
  // scope なし (HEAD ↔ 作業ツリー) の diff を開く
  const scope = section.key === "conflicted" ? undefined : section.key;
  const labelId = useId();
  const headerContents = (
    <>
      {onExpandedChange && (
        <span className={styles.changeSectionViewChevron} aria-hidden="true">
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </span>
      )}
      <span className={styles.changeSectionViewLabel} id={labelId}>
        {section.label}
      </span>
      {section.key === "committed" && baseBranch && (
        <span className={styles.changeSectionViewBase}>{baseBranch}</span>
      )}
      <LineStatLabel
        lineStat={section.totalLineStat}
        className={styles.changeSectionViewLineStat}
      />
    </>
  );

  return (
    <section className={styles.changeSectionView} role="group" aria-labelledby={labelId}>
      {onExpandedChange ? (
        <button
          type="button"
          className={`${styles.changeSectionViewHeader} ${styles.changeSectionViewToggle}`}
          onClick={() => onExpandedChange(!expanded)}
          aria-expanded={expanded}
        >
          {headerContents}
        </button>
      ) : (
        <div className={styles.changeSectionViewHeader} role="heading" aria-level={3}>
          {headerContents}
        </div>
      )}
      {expanded &&
        section.files.map((file) => {
          const isSelected =
            previewSelection?.path === file.path && previewSelection?.scope === scope;
          const lastSlash = file.path.lastIndexOf("/");
          const name = lastSlash < 0 ? file.path : file.path.slice(lastSlash + 1);
          const dir = lastSlash < 0 ? "" : file.path.slice(0, lastSlash);
          return (
            <div
              key={`${section.label}:${file.path}`}
              className={`${styles.changeItem} ${isSelected ? styles.selected : ""} ${file.reviewed ? styles.reviewed : ""} ${isTestFile(file.path) ? styles.testFile : ""}`}
              role="option"
              aria-selected={isSelected}
              aria-description={file.reviewed ? "Reviewed" : undefined}
              draggable
              onContextMenu={(event) => {
                event.preventDefault();
                void invoke("worktreeFiles:showPathMenu", worktreeId, file.path);
              }}
              onDragEnd={(event) => endPastePathDrag(event.currentTarget)}
              onDragStart={(event) =>
                beginPastePathDrag(
                  event.dataTransfer,
                  event.currentTarget,
                  pastePathBase + file.path,
                )
              }
              onClick={() => onPreviewSelectionChange({ path: file.path, scope })}
            >
              <span className={styles.changeStatus} style={{ color: statusColor(file.status) }}>
                {statusLabel(file.status)}
              </span>
              <span className={styles.changePath} title={file.path}>
                <span className={styles.changeFilename}>{name}</span>
                {dir && <span className={styles.changeDir}>{dir}</span>}
              </span>
              {file.lineStat && <LineStatLabel lineStat={file.lineStat} />}
            </div>
          );
        })}
    </section>
  );
}
