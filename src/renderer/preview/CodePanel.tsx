import { useState } from "react";
import type { GitDiffScope } from "../../shared/changes";
import { getPreviewInfo } from "./previewInfo";
import { isExternalPath } from "./previewSelection";
import type { FileViewMode } from "./fileViewMode";
import { CodePanelHeader } from "./CodePanelHeader";
import { EmptyState } from "../lib/EmptyState";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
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
  // Changes pane から選んだ時だけ入る scope。なしは HEAD ↔ 作業ツリーの合算 diff。
  scope?: GitDiffScope;
  worktreeId: string;
  // ヘッダの左端に出す、開いているファイルの worktree の名前。外のファイルは External と出す。
  worktreeLabel: string;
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
  // 別のファイルに移っても、次の値が届くまでは前の値のまま (Reviewed のチェックのガワを保つ)。
  const fileReviewLive = useLive("review:file", worktreeId, path, scope ?? null);
  const fileReview = fileReviewLive.failed ? null : (fileReviewLive.value ?? null);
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

  // worktree 外のファイル。git state には載らず、
  // 編集モードも対象外 (worktree 内のファイルだけ書き込みを許す)。
  const isExternal = isExternalPath(path);
  // staged 差分は index を見ているので、作業ツリーを編集する編集モードには入れない。
  // (unstaged / Files から開いた時は current 側が作業ツリーなので編集に入れる)。実在チェックは
  // 編集に入った EditModeEditor が実ファイルを読んで行う (削除済みなら "missing")。
  const editDisabledReason = isBinaryPreview
    ? "Binary files cannot be edited"
    : isExternal
      ? "Files outside the worktree cannot be edited"
      : scope === "staged" || scope === "committed"
        ? scope === "committed"
          ? "Committed diffs cannot be edited"
          : "Switch to the unstaged diff to edit"
        : undefined;
  const selectionKey = JSON.stringify([worktreeId, path, scope]);
  const targetProps = { path, scope, worktreeId };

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
        lineStat={isBinaryPreview ? undefined : fileReview?.lineStat}
        reviewed={fileReview?.reviewable ? (fileReview.reviewed ?? false) : undefined}
        reviewPending={isSettingReviewed || fileReviewLive.loading || fileReview?.reviewed === null}
        onReviewedChange={(nextReviewed) => {
          setIsSettingReviewed(true);
          void invoke(
            "review:setFileReviewed",
            worktreeId,
            path,
            scope ?? null,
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
