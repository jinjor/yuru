import { useState } from "react";
import type { GitChangeScope, GitDiffScope, WorktreeGitState } from "../../shared/changes";
import { getPreviewInfo } from "./previewInfo";
import { isExternalPath } from "./previewSelection";
import { getDefaultFileViewMode, type FileViewMode } from "./fileViewMode";
import { CodePanelHeader } from "./CodePanelHeader";
import { EmptyState } from "../lib/EmptyState";
import { invoke } from "../lib/ipc";
import { useLiveWhile } from "../lib/useLive";
import { EditModeEditor } from "./editor/EditModeEditor";
import { HtmlPreview } from "./HtmlPreview";
import { TextDiffPreview } from "./TextDiffPreview";
import { ImagePreview } from "./ImagePreview";
import { MediaPreview } from "./MediaPreview";
import { PdfPreview } from "./PdfPreview";
import styles from "./preview.module.css";

interface CodePanelProps {
  line?: number;
  onClose: () => void;
  path: string;
  scope?: GitChangeScope;
  worktreeId: string;
  worktreeLabel: string;
}

function resolvePreviewScope(
  gitState: WorktreeGitState | undefined,
  filePath: string,
): GitChangeScope | null {
  if (!gitState) {
    return null;
  }
  if (gitState.unstagedFiles.some((file) => file.path === filePath)) {
    return "unstaged";
  }
  if (gitState.stagedFiles.some((file) => file.path === filePath)) {
    return "staged";
  }
  if (gitState.conflictedFiles.some((file) => file.path === filePath)) {
    return "conflicted";
  }
  return null;
}

export function CodePanel({
  line,
  onClose,
  path,
  scope,
  worktreeId,
  worktreeLabel,
}: CodePanelProps) {
  const [isSettingReviewed, setIsSettingReviewed] = useState(false);
  const isExternal = isExternalPath(path);
  const needsGitState = !isExternal && (scope === undefined || scope === "conflicted");
  const gitStateLive = useLiveWhile(needsGitState, "changes:gitState", worktreeId);
  const gitState = gitStateLive.value;
  const isScopeResolved = isExternal || scope !== undefined || !gitStateLive.loading;
  const resolvedScope: GitChangeScope | null = isExternal
    ? null
    : (scope ?? resolvePreviewScope(gitState, path));
  const reviewScope: GitDiffScope | null = resolvedScope === "conflicted" ? null : resolvedScope;
  const fileReviewLive = useLiveWhile(
    reviewScope !== null,
    "review:file",
    worktreeId,
    path,
    reviewScope ?? "unstaged",
  );
  const fileReview =
    reviewScope !== null && !fileReviewLive.failed ? (fileReviewLive.value ?? null) : null;
  const lineStat =
    resolvedScope === "conflicted"
      ? gitState?.conflictedFiles.find((file) => file.path === path)?.lineStat
      : fileReview?.lineStat;
  const reviewed =
    reviewScope !== null && (fileReview ? fileReview.reviewable : fileReviewLive.loading)
      ? (fileReview?.reviewed ?? false)
      : undefined;
  const previewInfo = getPreviewInfo(path);
  const { kind: previewKind, isBinary: isBinaryPreview } = previewInfo;
  const hasRenderedPreview = previewKind !== null;
  const selectionKey = JSON.stringify([worktreeId, path, scope ?? null]);
  const defaultMode = getDefaultFileViewMode(previewInfo, resolvedScope !== null);
  const [modeState, setModeState] = useState<{
    selectionKey: string;
    mode: FileViewMode;
    resolved: boolean;
  }>(() => ({
    selectionKey,
    mode: defaultMode,
    resolved: isScopeResolved,
  }));

  let currentModeState = modeState;
  if (modeState.selectionKey !== selectionKey) {
    currentModeState = { selectionKey, mode: defaultMode, resolved: isScopeResolved };
    setModeState(currentModeState);
  } else if (!modeState.resolved && isScopeResolved) {
    currentModeState = { selectionKey, mode: defaultMode, resolved: true };
    setModeState(currentModeState);
  }
  const mode = currentModeState.mode;
  const handleModeChange = (nextMode: FileViewMode): void => {
    setModeState({ selectionKey, mode: nextMode, resolved: true });
  };

  const editDisabledReason = isBinaryPreview
    ? "Binary files cannot be edited"
    : isExternal
      ? "Files outside the worktree cannot be edited"
      : scope === "committed"
        ? "Committed diffs cannot be edited"
        : scope === "staged"
          ? "Switch to the unstaged diff to edit"
          : undefined;
  const targetProps = { path, scope: resolvedScope ?? undefined, worktreeId };

  return (
    <section className={styles.codePanel} aria-label="Code panel">
      <CodePanelHeader
        worktreeBadge={isExternal ? null : worktreeLabel}
        path={path}
        baseBranch={fileReview?.baseBranch}
        mode={mode}
        onModeChange={handleModeChange}
        showPreview={hasRenderedPreview}
        canEdit={!editDisabledReason}
        editDisabledReason={editDisabledReason}
        lineStat={isBinaryPreview ? undefined : lineStat}
        reviewed={reviewed}
        reviewPending={isSettingReviewed || fileReviewLive.loading || fileReview?.reviewed === null}
        onReviewedChange={(nextReviewed) => {
          if (!reviewScope) {
            return;
          }
          setIsSettingReviewed(true);
          void invoke(
            "review:setFileReviewed",
            worktreeId,
            path,
            reviewScope,
            nextReviewed,
          ).finally(() => setIsSettingReviewed(false));
        }}
        onClose={onClose}
      />
      <div className={styles.codePanelBody}>
        {!currentModeState.resolved ? (
          <EmptyState>Loading...</EmptyState>
        ) : mode === "edit" && !editDisabledReason ? (
          <EditModeEditor key={path} worktreeId={worktreeId} path={path} />
        ) : mode === "preview" && (previewKind === "image" || previewKind === "svg") ? (
          <ImagePreview key={selectionKey} {...targetProps} />
        ) : mode === "preview" && previewKind === "pdf" ? (
          <PdfPreview key={selectionKey} {...targetProps} />
        ) : mode === "preview" && (previewKind === "audio" || previewKind === "video") ? (
          <MediaPreview key={selectionKey} {...targetProps} />
        ) : mode === "preview" && previewKind === "html" ? (
          <HtmlPreview key={selectionKey} {...targetProps} />
        ) : isBinaryPreview ? (
          <EmptyState>Binary preview is not available</EmptyState>
        ) : (
          <TextDiffPreview key={selectionKey} {...targetProps} mode={mode} line={line} />
        )}
      </div>
    </section>
  );
}
