import { useEffect, useState } from "react";
import type { HtmlPreviewGrant } from "../../shared/preview";
import { EmptyState } from "../ui/EmptyState";
import { invoke } from "../utils/ipc";

interface HtmlPreviewProps {
  content: string;
  path: string;
  worktreeId: string;
}

type PreviewState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; grant: HtmlPreviewGrant };

export default function HtmlPreview({ content, path, worktreeId }: HtmlPreviewProps) {
  const [state, setState] = useState<PreviewState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    let grantId: string | null = null;
    // Activity の再表示では解放済みの grant を使わず、取得中の表示に戻す。
    // oxlint-disable-next-line react/set-state-in-effect
    setState({ status: "loading" });

    void invoke("htmlPreview:create", worktreeId, path, content).then((result) => {
      if (!result.ok) {
        if (!cancelled) {
          setState({ status: "unavailable" });
        }
        return;
      }

      grantId = result.data.id;
      if (cancelled) {
        void invoke("htmlPreview:release", grantId);
        return;
      }
      setState({ status: "ready", grant: result.data });
    });

    return () => {
      cancelled = true;
      if (grantId) {
        void invoke("htmlPreview:release", grantId);
      }
    };
  }, [content, path, worktreeId]);

  if (state.status !== "ready") {
    return (
      <EmptyState>
        {state.status === "loading" ? "Loading preview…" : "Preview is not available"}
      </EmptyState>
    );
  }

  return (
    <iframe
      className="html-preview-frame"
      src={state.grant.url}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      title={`Preview of ${path}`}
    />
  );
}
