import { useState } from "react";
import type { GitChangeScope, GitDiffScope, WorktreeGitState } from "../../shared/changes";
import { getPreviewInfo } from "./previewInfo";
import { isExternalPath } from "./previewSelection";
import type { FileViewMode } from "./fileViewMode";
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
  const gitState = useLiveWhile(needsGitState, "changes:gitState", worktreeId).value;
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
  // 描画できるファイルはプレビューを既定にし、それ以外は閲覧を既定にする。
  const { kind: previewKind, isBinary: isBinaryPreview } = getPreviewInfo(path);
  const hasRenderedPreview = previewKind !== null;
  const [mode, setMode] = useState<FileViewMode>(hasRenderedPreview ? "preview" : "view");

  // ファイルが変わったら既定モードに戻す。
  const [prevPath, setPrevPath] = useState(path);
  if (path !== prevPath) {
    setPrevPath(path);
    setMode(hasRenderedPreview ? "preview" : "view");
  }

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
  const selectionKey = JSON.stringify([worktreeId, path, scope]);
  const targetProps = { path, scope: resolvedScope ?? undefined, worktreeId };

  return (
    <section className={styles.codePanel} aria-label="Code panel">
      <CodePanelHeader
        worktreeBadge={isExternal ? null : worktreeLabel}
        path={path}
        baseBranch={fileReview?.baseBranch}
        mode={mode}
        onModeChange={setMode}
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
        {mode === "edit" && !editDisabledReason ? (
          <EditModeEditor key={path} worktreeId={worktreeId} path={path} />
        ) : mode === "preview" && previewKind === "image" ? (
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
