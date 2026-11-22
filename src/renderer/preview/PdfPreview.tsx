import { useEffect, useState } from "react";
import type { GitDiffScope } from "../../shared/changes";
import type { PdfPreviewOutcome, PreviewSide } from "../../shared/preview";
import { EmptyState } from "../ui/EmptyState";
import { resultDataOrNull } from "../utils/result";
import { invoke } from "../utils/ipc";
import { useLive } from "../utils/useLive";

interface PdfPreviewProps {
  path: string;
  scope?: GitDiffScope;
  worktreeId: string;
  poll: boolean;
}

type LoadState = { status: "loading" | "unavailable" } | { status: "ready"; source: PreviewSide };

export default function PdfPreview({ path, scope, worktreeId, poll }: PdfPreviewProps) {
  const live = useLive("preview:mediaDocument", worktreeId, path, scope ?? null, poll);
  const document = live.value === undefined ? null : resultDataOrNull(live.value);
  // 差分比較はしない。削除された PDF では削除前の版を表示する。
  const source = document?.current ?? document?.original;
  const state: LoadState = live.loading
    ? { status: "loading" }
    : source
      ? { status: "ready", source }
      : { status: "unavailable" };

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
    void invoke("pdfPreview:create", worktreeId, path, scope)
      .then((result) => {
        const next = resultDataOrNull(result) ?? { kind: "unavailable" };
        grantId = next.kind === "ready" ? next.grant.id : null;
        if (cancelled) {
          if (grantId) {
            void invoke("pdfPreview:release", grantId);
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
        void invoke("pdfPreview:release", grantId);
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
