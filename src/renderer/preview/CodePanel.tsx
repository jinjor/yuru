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
  // Changes pane から選んだ時だけ入る scope。なしは現在の作業状態から解決する。
  scope?: GitChangeScope;
  worktreeId: string;
  // ヘッダの左端に出す、開いているファイルの worktree の名前。外のファイルは External と出す。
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
  // worktree 外のファイル。git state には載らず、
  // 編集モードも対象外 (worktree 内のファイルだけ書き込みを許す)。
  const isExternal = isExternalPath(path);
  const needsGitState = !isExternal && (scope === undefined || scope === "conflicted");
  const gitStateLive = useLiveWhile(needsGitState, "changes:gitState", worktreeId);
  const gitState = gitStateLive.value;
  // Files 経由のときは gitState が届くまで差分の有無が確定しない。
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

  // 選択が変わったら既定モードに戻す。Files 経由で gitState の到着を待っていた場合は、
  // 差分の有無が確定した時点で既定モードを確定する (手動で切り替えた後は上書きしない)。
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

  // staged 差分は index を見ているので、作業ツリーを編集する編集モードには入れない。
  // (unstaged / Files から開いた時は current 側が作業ツリーなので編集に入れる)。実在チェックは
  // 編集に入った EditModeEditor が実ファイルを読んで行う (削除済みなら "missing")。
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
