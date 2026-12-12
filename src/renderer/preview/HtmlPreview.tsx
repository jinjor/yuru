import type { GitDiffScope } from "../../shared/changes";
import { EmptyState } from "../lib/EmptyState";
import { resultDataOrNull } from "../lib/result";
import { useLive } from "../lib/useLive";

interface HtmlPreviewProps {
  path: string;
  scope?: GitDiffScope;
  worktreeId: string;
}

export function HtmlPreview({ path, scope, worktreeId }: HtmlPreviewProps) {
  const live = useLive("preview:html", worktreeId, path, scope ?? null);
  const grant = live.value === undefined ? null : resultDataOrNull(live.value);

  if (live.loading || grant === null) {
    return (
      <EmptyState>{live.loading ? "Loading preview…" : "Preview is not available"}</EmptyState>
    );
  }

  return (
    <iframe
      className="html-preview-frame"
      src={grant.url}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      title={`Preview of ${path}`}
    />
  );
}
