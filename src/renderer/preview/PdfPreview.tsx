import type { GitDiffScope } from "../../shared/changes";
import { EmptyState } from "../lib/EmptyState";
import { resultDataOrNull } from "../lib/result";
import { useLive } from "../lib/useLive";

interface PdfPreviewProps {
  path: string;
  scope?: GitDiffScope;
  worktreeId: string;
}

export function PdfPreview({ path, scope, worktreeId }: PdfPreviewProps) {
  const live = useLive("preview:pdf", worktreeId, path, scope ?? null);
  const outcome = live.value === undefined ? null : resultDataOrNull(live.value);

  if (live.loading) {
    return <EmptyState>Loading PDF…</EmptyState>;
  }
  if (!outcome || outcome.kind === "unavailable") {
    return <EmptyState>PDF preview is not available</EmptyState>;
  }
  if (outcome.kind === "too-large") {
    const maxMiB = outcome.maxBytes / (1024 * 1024);
    return <EmptyState>{`PDF files larger than ${maxMiB} MiB cannot be previewed`}</EmptyState>;
  }
  // HTML sandbox 属性は Chromium の PDF plugin 自体を無効にするため付けない。
  // 専用 origin・PDF 固定の MIME・main の通信/遷移制限で隔離し、preload API は公開しない。
  return (
    <iframe
      className="pdf-preview-frame"
      src={`${outcome.grant.url}#view=FitH&navpanes=0`}
      referrerPolicy="no-referrer"
      title={`PDF preview of ${path}`}
    />
  );
}
