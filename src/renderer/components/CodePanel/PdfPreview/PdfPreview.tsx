import type { GitChangeScope } from "../../../../shared/changes";
import { EmptyState } from "../../../lib/EmptyState";
import { useLive } from "../../../lib/useLive";
import styles from "./PdfPreview.module.css";

interface PdfPreviewProps {
  path: string;
  scope?: GitChangeScope;
  worktreeId: string;
}

export function PdfPreview({ path, scope, worktreeId }: PdfPreviewProps) {
  const live = useLive("preview:pdf", worktreeId, path, scope ?? null);
  const outcome = live.failed ? null : (live.value ?? null);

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
  return (
    <iframe
      className={styles.pdfPreview}
      src={`${outcome.grant.url}#view=FitH&navpanes=0`}
      referrerPolicy="no-referrer"
      title={`PDF preview of ${path}`}
    />
  );
}
