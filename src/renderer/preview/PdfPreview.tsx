import { useEffect, useState } from "react";
import type { GitDiffScope } from "../../shared/changes";
import type { PdfPreviewOutcome, PreviewSide } from "../../shared/preview";
import { EmptyState } from "../ui/EmptyState";
import { startPollingLoop } from "../utils/polling";
import { resultDataOrNull } from "../utils/result";

interface PdfPreviewProps {
  path: string;
  scope?: GitDiffScope;
  worktreeId: string;
  poll: boolean;
}

type LoadState = { status: "loading" | "unavailable" } | { status: "ready"; source: PreviewSide };

export default function PdfPreview({ path, scope, worktreeId, poll }: PdfPreviewProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  useEffect(() => {
    let cancelled = false;
    // oxlint-disable-next-line react/set-state-in-effect
    setState({ status: "loading" });
    const load = async (): Promise<void> => {
      const result = await window.electronAPI.getPreviewDiffDocument(worktreeId, path, scope);
      if (cancelled) {
        return;
      }
      const document = resultDataOrNull(result);
      // 差分比較はしない。削除された PDF では削除前の版を表示する。
      const source = document?.current ?? document?.original;
      setState(source ? { status: "ready", source } : { status: "unavailable" });
    };
    let stop: (() => void) | undefined;
    if (poll) {
      stop = startPollingLoop(load, 3000);
    } else {
      void load();
    }
    return () => {
      cancelled = true;
      stop?.();
    };
  }, [path, scope, worktreeId, poll]);

  if (state.status !== "ready") {
    return (
      <EmptyState>
        {state.status === "loading" ? "Loading PDF…" : "PDF preview is not available"}
      </EmptyState>
    );
  }
  return (
    <PdfDocument
      key={JSON.stringify([worktreeId, path, scope, state.source.contentId])}
      path={path}
      scope={scope}
      worktreeId={worktreeId}
    />
  );
}

function PdfDocument({ path, scope, worktreeId }: Omit<PdfPreviewProps, "poll">) {
  const [outcome, setOutcome] = useState<PdfPreviewOutcome | null>(null);
  useEffect(() => {
    let cancelled = false;
    let grantId: string | null = null;
    void window.electronAPI
      .createPdfPreview(worktreeId, path, scope)
      .then((result) => {
        const next = resultDataOrNull(result) ?? { kind: "unavailable" };
        grantId = next.kind === "ready" ? next.grant.id : null;
        if (cancelled) {
          if (grantId) {
            void window.electronAPI.releasePdfPreview(grantId);
          }
          return;
        }
        setOutcome(next);
      })
      .catch(() => {
        if (!cancelled) {
          setOutcome({ kind: "unavailable" });
        }
      });
    return () => {
      cancelled = true;
      if (grantId) {
        void window.electronAPI.releasePdfPreview(grantId);
      }
    };
  }, [path, scope, worktreeId]);

  if (!outcome) {
    return <EmptyState>Loading PDF…</EmptyState>;
  }
  if (outcome.kind === "too-large") {
    const maxMiB = outcome.maxBytes / (1024 * 1024);
    return <EmptyState>{`PDF files larger than ${maxMiB} MiB cannot be previewed`}</EmptyState>;
  }
  if (outcome.kind === "unavailable") {
    return <EmptyState>PDF preview is not available</EmptyState>;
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
