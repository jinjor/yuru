import { ChevronDown, ChevronRight } from "lucide-react";
import { useId, useState } from "react";
import type { GitDiffScope, GitFileStatus, WorktreeGitState } from "../../../../shared/changes";
import { isTestFile } from "../testFile";
import type { PreviewSelection } from "../../CodePanel";
import { LineStatLabel } from "../../../lib/LineStatLabel";
import { buildChangeSections, type ChangeSection } from "./changes";
import { EmptyState } from "../../../lib/EmptyState";
import { beginPastePathDrag, endPastePathDrag } from "../../../lib/fileDrag";
import { invoke } from "../../../lib/ipc";
import { useLive } from "../../../lib/useLive";
import styles from "./ChangesPane.module.css";

interface ChangesPaneProps {
  gitState: WorktreeGitState;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  terminalDropPathPrefix: string;
  previewSelection: PreviewSelection | null;
  worktreeId: string;
}

function getStatusColor(status: string): string {
  switch (status) {
    case "M":
      return "#e2c08d";
    case "A":
    case "R":
    case "??":
      return "#73c991";
    case "D":
      return "#c74e39";
    case "!":
      return "#f08f86";
    default:
      return "#888";
  }
}

function getStatusLabel(status: string): string {
  switch (status) {
    case "??":
      return "U";
    default:
      return status;
  }
}

export function ChangesPane({
  gitState,
  onPreviewSelectionChange,
  terminalDropPathPrefix,
  previewSelection,
  worktreeId,
}: ChangesPaneProps) {
  const { committedChanges } = gitState;
  const [isCommittedExpanded, setIsCommittedExpanded] = useState(false);
  const noBaseLabelId = useId();
  const reviewState = useLive("review:state", worktreeId).value ?? null;
  const addReviewedState = (scope: GitDiffScope, files: readonly GitFileStatus[]) =>
    files.map((file) => ({
      ...file,
      reviewed: reviewState?.[scope].includes(file.path) ?? false,
    }));
  const sections = buildChangeSections({
    conflictedFiles: gitState.conflictedFiles,
    committedFiles: addReviewedState(
      "committed",
      committedChanges?.kind === "ready" ? committedChanges.files : [],
    ),
    stagedFiles: addReviewedState("staged", gitState.stagedFiles),
    unstagedFiles: addReviewedState("unstaged", gitState.unstagedFiles),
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

  return (
    <div className={styles.changesPane} role="listbox" aria-label="Changed files">
      {conflictedSection && (
        <ChangeSectionView
          section={conflictedSection}
          onPreviewSelectionChange={onPreviewSelectionChange}
          terminalDropPathPrefix={terminalDropPathPrefix}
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
          terminalDropPathPrefix={terminalDropPathPrefix}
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
  terminalDropPathPrefix,
  previewSelection,
  worktreeId,
}: {
  section: ChangeSection;
  baseBranch?: string;
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  terminalDropPathPrefix: string;
  previewSelection: PreviewSelection | null;
  worktreeId: string;
}) {
  const scope = section.key;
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
                  terminalDropPathPrefix + file.path,
                )
              }
              onClick={() => onPreviewSelectionChange({ path: file.path, scope })}
            >
              <span className={styles.changeStatus} style={{ color: getStatusColor(file.status) }}>
                {getStatusLabel(file.status)}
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
