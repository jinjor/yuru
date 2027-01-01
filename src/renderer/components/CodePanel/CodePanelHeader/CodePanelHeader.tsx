import { BookOpen, Check, ExternalLink, Eye, Pencil, X } from "lucide-react";
import type { GitLineStat } from "../../../../shared/changes";
import type { FileViewMode } from "../fileViewMode";
import { LineStatLabel } from "../../../lib/LineStatLabel";
import { IconButton } from "../../../lib/IconButton";
import { PanelHeader } from "../../../lib/PanelHeader";
import styles from "./CodePanelHeader.module.css";

interface CodePanelHeaderProps {
  worktreeBadge: string | null;
  baseBranch?: string;
  path: string;
  mode: FileViewMode;
  onModeChange: (mode: FileViewMode) => void;
  onOpenInBrowser?: () => void;
  showPreview: boolean;
  canEdit: boolean;
  editDisabledReason?: string;
  lineStat?: GitLineStat;
  reviewed?: boolean;
  reviewPending: boolean;
  onReviewedChange: (reviewed: boolean) => void;
  onClose: () => void;
}

function splitPath(path: string): { name: string; dir: string } {
  const lastSlash = path.lastIndexOf("/");
  if (lastSlash < 0) {
    return { name: path, dir: "" };
  }
  return { name: path.slice(lastSlash + 1), dir: path.slice(0, lastSlash) };
}

export function CodePanelHeader({
  worktreeBadge,
  baseBranch,
  path,
  mode,
  onModeChange,
  onOpenInBrowser,
  showPreview,
  canEdit,
  editDisabledReason,
  lineStat,
  reviewed,
  reviewPending,
  onReviewedChange,
  onClose,
}: CodePanelHeaderProps) {
  const { name, dir } = splitPath(path);

  return (
    <PanelHeader className={styles.codePanelHeader}>
      {worktreeBadge === null ? (
        <span
          className={`${styles.codePanelScopeLabel} ${styles.codePanelWorktreeBadge} ${styles.external}`}
          aria-label="Worktree: External"
        >
          External
        </span>
      ) : (
        <span
          className={`${styles.codePanelScopeLabel} ${styles.codePanelWorktreeBadge}`}
          aria-label={`Worktree: ${worktreeBadge}`}
          title={worktreeBadge}
        >
          <span>{worktreeBadge}</span>
        </span>
      )}
      <div className={styles.codePanelFilemeta}>
        <div className={styles.codePanelFilepath}>
          <span className={styles.codePanelFilename} role="heading" aria-level={2}>
            {name}
          </span>
          {dir && (
            <span className={styles.codePanelDir} title={path}>
              {dir}
            </span>
          )}
        </div>
        {onOpenInBrowser && (
          <IconButton label="Open in browser" size="sm" onClick={onOpenInBrowser}>
            <ExternalLink size={13} strokeWidth={2} />
          </IconButton>
        )}
      </div>
      {baseBranch && (
        <span className={styles.codePanelScopeLabel}>
          from <span>{baseBranch}</span>
        </span>
      )}
      <div className={styles.codePanelModeSegment} role="group" aria-label="View mode">
        {showPreview && (
          <button
            type="button"
            className={`${styles.codePanelModeBtn} ${mode === "preview" ? styles.active : ""}`}
            onClick={() => onModeChange("preview")}
            aria-pressed={mode === "preview"}
            title="Preview"
          >
            <BookOpen size={15} strokeWidth={2} />
          </button>
        )}
        <button
          type="button"
          className={`${styles.codePanelModeBtn} ${mode === "view" ? styles.active : ""}`}
          onClick={() => onModeChange("view")}
          aria-pressed={mode === "view"}
          title="View"
        >
          <Eye size={15} strokeWidth={2} />
        </button>
        <button
          type="button"
          className={`${styles.codePanelModeBtn} ${mode === "edit" ? styles.active : ""}`}
          onClick={() => onModeChange("edit")}
          disabled={!canEdit}
          aria-pressed={mode === "edit"}
          title={canEdit ? "Edit" : (editDisabledReason ?? "Cannot edit this view")}
        >
          <Pencil size={15} strokeWidth={2} />
        </button>
      </div>
      {reviewed !== undefined && (
        <button
          type="button"
          className={`${styles.reviewedToggle} ${reviewed ? styles.on : ""}`}
          onClick={() => onReviewedChange(!reviewed)}
          disabled={reviewPending}
          aria-pressed={reviewed}
        >
          <span className={styles.reviewedToggleDot} aria-hidden="true">
            {reviewed && <Check size={8} strokeWidth={4} />}
          </span>
          Reviewed
        </button>
      )}
      {lineStat && <LineStatLabel lineStat={lineStat} />}
      <IconButton label="Close code panel" onClick={onClose}>
        <X size={14} strokeWidth={2} />
      </IconButton>
    </PanelHeader>
  );
}
