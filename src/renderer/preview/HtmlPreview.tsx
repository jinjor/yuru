import type { GitChangeScope } from "../../shared/changes";
import { EmptyState } from "../lib/EmptyState";
import { useLive } from "../lib/useLive";
import styles from "./preview.module.css";

interface HtmlPreviewProps {
  path: string;
  scope?: GitChangeScope;
  worktreeId: string;
}

export function HtmlPreview({ path, scope, worktreeId }: HtmlPreviewProps) {
  const live = useLive("preview:html", worktreeId, path, scope ?? null);
  const grant = live.failed ? null : (live.value ?? null);

  // selectionKey で再マウントされるため、grant が残ったまま loading になるのは
  // Activity で隠れて再表示される間だけ。iframe を残して非表示中も無駄にアンマウントしない。
  if (grant === null) {
    return (
      <EmptyState>{live.loading ? "Loading preview…" : "Preview is not available"}</EmptyState>
    );
  }

  return (
    <iframe
      className={styles.htmlPreview}
      src={grant.url}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      title={`Preview of ${path}`}
    />
  );
}
