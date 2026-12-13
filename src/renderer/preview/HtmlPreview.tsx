import type { GitDiffScope } from "../../shared/changes";
import { EmptyState } from "../lib/EmptyState";
import { useLive } from "../lib/useLive";
import styles from "./preview.module.css";

interface HtmlPreviewProps {
  path: string;
  scope?: GitDiffScope;
  worktreeId: string;
}

export function HtmlPreview({ path, scope, worktreeId }: HtmlPreviewProps) {
  const live = useLive("preview:html", worktreeId, path, scope ?? null);
  const grant = live.failed ? null : (live.value ?? null);

  if (live.loading || grant === null) {
    return (
      <EmptyState>{live.loading ? "Loading preview…" : "Preview is not available"}</EmptyState>
    );
  }

  return (
    <iframe
      className={styles.htmlPreviewFrame}
      src={grant.url}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      title={`Preview of ${path}`}
    />
  );
}
