import { useCallback, useEffect, useMemo, useState } from "react";
import { diffArrays } from "diff";
import { getPreviewInfo } from "./previewInfo";
import type { GitChangeScope } from "../../shared/changes";
import { BlameAnnotation, type BlameLoad, type CommitDetails } from "./blame/BlameAnnotation";
import { isExternalPath } from "./previewSelection";
import { SourceViewer, type SourceLine } from "./SourceViewer";
import { tokenizeCode, type TokenizedLine } from "./highlight";
import type { FileViewMode } from "./fileViewMode";
import { resultDataOrNull } from "../lib/result";
import { EmptyState } from "../lib/EmptyState";
import { useLive, useLiveWhile } from "../lib/useLive";
import { invoke } from "../lib/ipc";
import { MarkdownPreview } from "./MarkdownPreview";

interface TextDiffPreviewProps {
  mode: FileViewMode;
  line?: number;
  path: string;
  scope?: GitChangeScope;
  worktreeId: string;
}

export function TextDiffPreview({ mode, line, path, scope, worktreeId }: TextDiffPreviewProps) {
  const diffLive = useLive("preview:diffDocument", worktreeId, path, scope ?? null);
  const diffDocument = diffLive.failed ? null : (diffLive.value ?? null);
  const isLoadingDiff = diffLive.loading;
  const [tokenizedLines, setLines] = useState<SourceLine[]>([]);
  const openedLocation = JSON.stringify([path, scope ?? null, line ?? null]);
  const [clickedLine, setClickedLine] = useState<{ location: string; line: number } | null>(null);
  const focusedLine = clickedLine?.location === openedLocation ? clickedLine.line : line;
  const focusLine = (lineNumber: number): void => {
    setClickedLine({ location: openedLocation, line: lineNumber });
  };

  const { kind: displayPreviewKind } = getPreviewInfo(path);
  const originalContent = diffDocument?.originalContent ?? null;
  const currentContent = diffDocument?.currentContent ?? null;
  const lines = originalContent === null && currentContent === null ? [] : tokenizedLines;
  const fileSize = diffDocument?.size ?? null;
  const isBinary = diffDocument?.isBinary ?? false;

  const isExternal = isExternalPath(path);

  const body: "empty" | "markdown" | "binary" | "source" =
    diffDocument === null
      ? "empty"
      : mode === "preview" && displayPreviewKind === "markdown"
        ? "markdown"
        : isBinary
          ? "binary"
          : "source";
  const canFocusLine = !isExternal;
  const blameLive = useLiveWhile(
    body === "source" && canFocusLine && focusedLine !== undefined,
    "preview:blame",
    worktreeId,
    path,
    scope ?? null,
  );
  const blameLoad: BlameLoad = blameLive.loading
    ? { status: "loading" }
    : blameLive.failed
      ? { status: "failed" }
      : { status: "ready", blame: blameLive.value ?? null };
  const { commitDetails, requestCommitDetails } = useCommitDetails({ worktreeId, path, scope });

  useEffect(() => {
    let cancelled = false;

    if (originalContent === null && currentContent === null) {
      return;
    }

    const original = originalContent ?? "";
    const current = currentContent ?? "";

    Promise.all([
      tokenizeCode(original, path, fileSize),
      tokenizeCode(current, path, fileSize),
    ]).then(([originalTokenized, currentTokenized]) => {
      if (cancelled) {
        return;
      }

      const originalLines = original.split("\n");
      const currentLines = current.split("\n");
      setLines(computeDiffLines(originalTokenized, currentTokenized, originalLines, currentLines));
    });

    return () => {
      cancelled = true;
    };
  }, [currentContent, fileSize, originalContent, path]);

  return (
    <>
      {body === "empty" ? (
        <EmptyState>{isLoadingDiff ? "Loading..." : "Preview is not available"}</EmptyState>
      ) : body === "markdown" ? (
        <MarkdownPreview content={currentContent ?? ""} />
      ) : body === "binary" ? (
        <EmptyState>Binary preview is not available</EmptyState>
      ) : (
        <SourceViewer
          lines={lines}
          scrollToLine={line}
          focusedLine={canFocusLine ? focusedLine : undefined}
          onFocusLine={canFocusLine ? focusLine : undefined}
          focusedLineEnd={
            focusedLine === undefined ? null : (
              <BlameAnnotation
                load={blameLoad}
                commitDetails={commitDetails}
                onOpenCard={requestCommitDetails}
                lineNumber={focusedLine}
              />
            )
          }
        />
      )}
    </>
  );
}

interface UseCommitDetailsOptions {
  worktreeId: string;
  path: string;
  scope: GitChangeScope | undefined;
}

const NO_DETAILS: ReadonlyMap<string, CommitDetails> = new Map();

function useCommitDetails({ worktreeId, path, scope }: UseCommitDetailsOptions): {
  commitDetails: ReadonlyMap<string, CommitDetails>;
  requestCommitDetails: (oid: string) => void;
} {
  const fileKey = JSON.stringify([worktreeId, path, scope ?? null]);
  const [details, setDetails] = useState<{
    fileKey: string;
    byOid: ReadonlyMap<string, CommitDetails>;
  } | null>(null);

  const commitDetails = details?.fileKey === fileKey ? details.byOid : NO_DETAILS;

  const updateCommitDetails = useCallback(
    (oid: string, patch: Partial<CommitDetails>) => {
      setDetails((current) => {
        const entry = current?.fileKey === fileKey ? current.byOid.get(oid) : undefined;
        if (!current || !entry) {
          return current;
        }
        return { fileKey, byOid: new Map(current.byOid).set(oid, { ...entry, ...patch }) };
      });
    },
    [fileKey],
  );

  const requestCommitDetails = useCallback(
    (oid: string) => {
      if (commitDetails.has(oid)) {
        return;
      }
      setDetails((current) => {
        const byOid = new Map(current?.fileKey === fileKey ? current.byOid : []);
        byOid.set(oid, { message: null, pullRequests: null });
        return { fileKey, byOid };
      });
      void invoke("preview:commitMessage", worktreeId, oid).then((result) => {
        updateCommitDetails(oid, { message: resultDataOrNull(result) });
      });
      void invoke("preview:findPullRequestsContainingCommit", worktreeId, oid).then((result) => {
        updateCommitDetails(oid, { pullRequests: resultDataOrNull(result) });
      });
    },
    [commitDetails, fileKey, updateCommitDetails, worktreeId],
  );

  return useMemo(
    () => ({ commitDetails, requestCommitDetails }),
    [commitDetails, requestCommitDetails],
  );
}

function computeDiffLines(
  originalTokenized: TokenizedLine[],
  currentTokenized: TokenizedLine[],
  originalLines: string[],
  currentLines: string[],
): SourceLine[] {
  const changes = diffArrays(originalLines, currentLines);
  const result: SourceLine[] = [];
  let oldLineIndex = 0;
  let newLineIndex = 0;

  for (const change of changes) {
    if (change.removed) {
      for (let i = 0; i < change.value.length; i++) {
        result.push({
          tokens: originalTokenized[oldLineIndex]?.tokens ?? [
            { content: originalLines[oldLineIndex] ?? "", color: "#d4d4d4", offset: 0 },
          ],
          lineNumber: undefined,
          diff: "deleted",
        });
        oldLineIndex++;
      }
      continue;
    }

    if (change.added) {
      for (let i = 0; i < change.value.length; i++) {
        result.push({
          tokens: currentTokenized[newLineIndex]?.tokens ?? [
            { content: currentLines[newLineIndex] ?? "", color: "#d4d4d4", offset: 0 },
          ],
          lineNumber: newLineIndex + 1,
          diff: "added",
        });
        newLineIndex++;
      }
      continue;
    }

    for (let i = 0; i < change.value.length; i++) {
      result.push({
        tokens: currentTokenized[newLineIndex]?.tokens ?? [
          { content: currentLines[newLineIndex] ?? "", color: "#d4d4d4", offset: 0 },
        ],
        lineNumber: newLineIndex + 1,
      });
      oldLineIndex++;
      newLineIndex++;
    }
  }

  return result;
}
