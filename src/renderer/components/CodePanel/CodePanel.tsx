import { useState } from "react";
import type { GitChangeScope, GitDiffScope, WorktreeGitState } from "../../../shared/changes";
import { getPreviewInfo } from "./previewInfo";
import type { CodeLocation, CodeNavigationOrigin } from "../../../shared/code-navigation";
import type { PreviewSelection, ScrollTarget } from "./previewSelection";
import { isAbsolutePath } from "../../lib/filePath";
import { getDefaultFileViewMode, type FileViewMode } from "./fileViewMode";
import { CodePanelHeader } from "./CodePanelHeader";
import { EmptyState } from "../../lib/EmptyState";
import { useErrorToast } from "../../lib/ErrorToast";
import { invoke } from "../../lib/ipc";
import { useLiveWhile } from "../../lib/useLive";
import { EditModeEditor } from "./EditModeEditor";
import { HtmlPreview } from "./HtmlPreview";
import { TextDiffPreview } from "./TextDiffPreview";
import { ImagePreview } from "./ImagePreview";
import { MediaPreview } from "./MediaPreview";
import { PdfPreview } from "./PdfPreview";
import styles from "./CodePanel.module.css";

interface CodePanelProps {
  onClose: () => void;
  onFindReferences: (origin: CodeNavigationOrigin, scope: GitChangeScope | undefined) => void;
  onSelectionChange: (selection: PreviewSelection) => void;
  selection: PreviewSelection;
  worktreeId: string;
  worktreeLabel: string;
}

const NO_SCROLL_TARGET: ScrollTarget = {};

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

interface ModeState {
  selectionKey: string;
  scrollTarget: ScrollTarget;
  mode: FileViewMode;
  resolved: boolean;
}

function resolveModeState(current: ModeState, defaults: ModeState): ModeState {
  if (current.selectionKey !== defaults.selectionKey || (!current.resolved && defaults.resolved)) {
    return defaults;
  }
  if (current.scrollTarget === defaults.scrollTarget) {
    return current;
  }
  const { scrollTarget } = defaults;
  const leavesEdit = current.mode === "edit" && scrollTarget.line !== undefined;
  return { ...current, scrollTarget, mode: leavesEdit ? "view" : current.mode };
}

export function CodePanel({
  onClose,
  onFindReferences,
  onSelectionChange,
  selection,
  worktreeId,
  worktreeLabel,
}: CodePanelProps) {
  const { path, scope } = selection;
  const scrollTarget: ScrollTarget = selection.line === undefined ? NO_SCROLL_TARGET : selection;
  const showErrorToast = useErrorToast();
  const [isSettingReviewed, setIsSettingReviewed] = useState(false);
  const isExternal = isAbsolutePath(path);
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
  const defaultModeState: ModeState = {
    selectionKey,
    scrollTarget,
    mode: defaultMode,
    resolved: isScopeResolved,
  };
  const [modeState, setModeState] = useState(defaultModeState);
  const currentModeState = resolveModeState(modeState, defaultModeState);
  if (currentModeState !== modeState) {
    setModeState(currentModeState);
  }
  const mode = currentModeState.mode;
  const handleModeChange = (nextMode: FileViewMode): void => {
    setModeState({ ...defaultModeState, mode: nextMode, resolved: true });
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
  const openLocation = (location: CodeLocation): void => {
    onSelectionChange({
      path: location.path,
      line: location.lineNumber,
      scope: location.path === path ? scope : undefined,
    });
  };
  const targetProps = { path, scope: resolvedScope ?? undefined, worktreeId };
  const openInBrowser =
    previewKind === "html"
      ? () => {
          void invoke("preview:openHtmlInBrowser", worktreeId, path).then((result) => {
            if (!result.ok) {
              showErrorToast(
                "Failed to open HTML in browser.",
                result.error.detail ?? result.error.message,
              );
            }
          });
        }
      : undefined;

  return (
    <section className={styles.codePanel} aria-label="Code panel">
      <CodePanelHeader
        worktreeBadge={isExternal ? null : worktreeLabel}
        path={path}
        baseBranch={fileReview?.baseBranch}
        mode={mode}
        onModeChange={handleModeChange}
        onOpenInBrowser={openInBrowser}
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
          <TextDiffPreview
            key={selectionKey}
            {...targetProps}
            mode={mode}
            onFindReferences={(origin) => onFindReferences(origin, scope)}
            onOpenLocation={openLocation}
            scrollTarget={scrollTarget}
          />
        )}
      </div>
    </section>
  );
}
