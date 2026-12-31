import { useRef, useState, type SyntheticEvent } from "react";
import type { GitChangeScope } from "../../../../shared/changes";
import type { PreviewDiffDocument, PreviewSide } from "../../../../shared/preview";
import { getPreviewInfo } from "../previewInfo";
import { formatBytes, formatDuration } from "../../../lib/format";
import { EmptyState } from "../../../lib/EmptyState";
import { buildPreviewFileUrl } from "../fileUrl";
import { useLive } from "../../../lib/useLive";
import { DiffSide } from "../DiffSide";
import { DiffSideColumns } from "../DiffSideColumns";
import styles from "./MediaPreview.module.css";

interface MediaPreviewProps {
  path: string;
  scope?: GitChangeScope;
  worktreeId: string;
}

type LoadState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; document: PreviewDiffDocument };

interface MeasuredMedia {
  duration: number | null;
  width: number;
  height: number;
}

export function MediaPreview({ path, scope, worktreeId }: MediaPreviewProps) {
  const live = useLive("preview:mediaDocument", worktreeId, path, scope ?? null);
  const document = live.failed ? null : (live.value ?? null);
  const state: LoadState = live.loading
    ? { status: "loading" }
    : document === null
      ? { status: "unavailable" }
      : { status: "ready", document };

  if (state.status !== "ready") {
    return (
      <EmptyState>
        {state.status === "loading" ? "Loading media…" : "Media preview is not available"}
      </EmptyState>
    );
  }

  const { original, current } = state.document;
  const { kind } = getPreviewInfo(path);
  if (kind !== "audio" && kind !== "video") {
    return <EmptyState>Media preview is not available</EmptyState>;
  }

  if (original === null || current === null || original.contentId === current.contentId) {
    const media = current ?? original;
    if (media === null) {
      return <EmptyState>Media preview is not available</EmptyState>;
    }
    return (
      <div className={styles.mediaPreview}>
        <MediaSideView
          kind={kind}
          media={media}
          label={original === null ? "Added" : current === null ? "Deleted" : null}
        />
      </div>
    );
  }

  return (
    <div className={styles.mediaPreview}>
      <DiffSideColumns>
        <MediaSideView kind={kind} media={original} label="Before" />
        <MediaSideView kind={kind} media={current} label="After" />
      </DiffSideColumns>
    </div>
  );
}

function MediaSideView({
  kind,
  media,
  label,
}: {
  kind: "audio" | "video";
  media: PreviewSide;
  label: string | null;
}) {
  const positionRef = useRef({ time: 0, playing: false });
  const [failed, setFailed] = useState(false);
  const [measured, setMeasured] = useState<MeasuredMedia | null>(null);

  const rememberPosition = (event: SyntheticEvent<HTMLMediaElement>): void => {
    const element = event.currentTarget;
    positionRef.current = { time: element.currentTime, playing: !element.paused };
  };

  const handleLoadedMetadata = (event: SyntheticEvent<HTMLMediaElement>): void => {
    const element = event.currentTarget;
    setMeasured({
      duration: Number.isFinite(element.duration) ? element.duration : null,
      width: element instanceof HTMLVideoElement ? element.videoWidth : 0,
      height: element instanceof HTMLVideoElement ? element.videoHeight : 0,
    });

    const { time, playing } = positionRef.current;
    if (time > 0) {
      element.currentTime = Math.min(time, element.duration || time);
    }
    if (playing) {
      void element.play().catch(() => {});
    }
  };

  const mediaProps = {
    src: buildPreviewFileUrl(media),
    controls: true,
    controlsList: "nodownload",
    preload: "metadata" as const,
    onLoadedMetadata: handleLoadedMetadata,
    onTimeUpdate: rememberPosition,
    onPlay: rememberPosition,
    onPause: rememberPosition,
    onError: () => setFailed(true),
  };

  return (
    <DiffSide label={label} meta={describeSide(media.byteLength, measured)}>
      {failed ? (
        <div className={styles.mediaPlaceholder}>This file cannot be played here</div>
      ) : kind === "audio" ? (
        <audio {...mediaProps} />
      ) : (
        <video {...mediaProps} />
      )}
    </DiffSide>
  );
}

function describeSide(byteLength: number, measured: MeasuredMedia | null): string {
  const parts: string[] = [];
  if (measured !== null && measured.width > 0) {
    parts.push(`${measured.width} × ${measured.height}`);
  }
  if (measured !== null && measured.duration !== null) {
    parts.push(formatDuration(measured.duration));
  }
  parts.push(formatBytes(byteLength));
  return parts.join(" · ");
}
