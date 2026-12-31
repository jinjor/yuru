import { useEffect, useState } from "react";
import type { GitChangeScope } from "../../../../shared/changes";
import type { PreviewSide } from "../../../../shared/preview";
import { formatBytes } from "../../../lib/format";
import { EmptyState } from "../../../lib/EmptyState";
import { buildPreviewFileUrl } from "../fileUrl";
import { useLive } from "../../../lib/useLive";
import { DiffSide } from "../DiffSide";
import { DiffSideColumns } from "../DiffSideColumns";
import styles from "./ImagePreview.module.css";

interface ImagePreviewProps {
  path: string;
  scope?: GitChangeScope;
  worktreeId: string;
}

interface ImageSize {
  width: number;
  height: number;
}

interface ImageLayer {
  image: PreviewSide;
  size: ImageSize | null;
}

type LoadState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "ready"; original: ImageLayer | null; current: ImageLayer | null };

export function ImagePreview({ path, scope, worktreeId }: ImagePreviewProps) {
  const live = useLive("preview:mediaDocument", worktreeId, path, scope ?? null);
  const document = live.loading || live.failed ? null : (live.value ?? null);
  const subscriptionKey = JSON.stringify([worktreeId, path, scope ?? null]);
  const [measured, setMeasured] = useState<{
    subscriptionKey: string;
    original: ImageLayer | null;
    current: ImageLayer | null;
  } | null>(null);

  useEffect(() => {
    if (document === null) {
      return;
    }
    let cancelled = false;
    void Promise.all([loadImageLayer(document.original), loadImageLayer(document.current)]).then(
      ([original, current]) => {
        if (!cancelled) {
          setMeasured({ subscriptionKey, original, current });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [document, subscriptionKey]);

  const state: LoadState = live.loading
    ? { status: "loading" }
    : document === null
      ? { status: "unavailable" }
      : measured?.subscriptionKey === subscriptionKey
        ? { status: "ready", original: measured.original, current: measured.current }
        : { status: "loading" };

  if (state.status !== "ready") {
    return (
      <EmptyState>
        {state.status === "loading" ? "Loading image…" : "Image preview is not available"}
      </EmptyState>
    );
  }

  const { original, current } = state;

  if (
    original === null ||
    current === null ||
    original.image.contentId === current.image.contentId
  ) {
    const layer = current ?? original;
    if (layer === null) {
      return <EmptyState>Image preview is not available</EmptyState>;
    }
    return (
      <div className={styles.imagePreview}>
        <ImageSideView
          layer={layer}
          box={layer.size}
          label={original === null ? "Added" : current === null ? "Deleted" : null}
        />
      </div>
    );
  }

  const box = computeCombinedSize(original, current);
  return (
    <div className={styles.imagePreview}>
      <DiffSideColumns>
        <ImageSideView layer={original} box={box} label="Before" />
        <ImageSideView layer={current} box={box} label="After" />
      </DiffSideColumns>
    </div>
  );
}

function ImageSideView({
  layer,
  box,
  label,
}: {
  layer: ImageLayer;
  box: ImageSize | null;
  label: string | null;
}) {
  return (
    <DiffSide label={label} meta={describeLayer(layer)}>
      {box && layer.size ? (
        <div
          className={styles.imageStage}
          style={{
            width: `min(100%, ${box.width}px)`,
            aspectRatio: `${box.width} / ${box.height}`,
          }}
        >
          <img
            className={styles.imageLayer}
            src={buildPreviewFileUrl(layer.image)}
            alt=""
            style={{
              width: `${(layer.size.width / box.width) * 100}%`,
              height: `${(layer.size.height / box.height) * 100}%`,
            }}
          />
        </div>
      ) : (
        <div className={`${styles.imageStage} ${styles.auto}`}>
          <img className={styles.imageAuto} src={buildPreviewFileUrl(layer.image)} alt="" />
        </div>
      )}
    </DiffSide>
  );
}

async function loadImageLayer(image: PreviewSide | null): Promise<ImageLayer | null> {
  if (image === null) {
    return null;
  }
  return { image, size: await loadImageSize(buildPreviewFileUrl(image)) };
}

function loadImageSize(url: string): Promise<ImageSize | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      resolve(
        image.naturalWidth > 0 && image.naturalHeight > 0
          ? { width: image.naturalWidth, height: image.naturalHeight }
          : null,
      );
    };
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

function computeCombinedSize(original: ImageLayer, current: ImageLayer): ImageSize | null {
  if (original.size === null || current.size === null) {
    return null;
  }
  return {
    width: Math.max(original.size.width, current.size.width),
    height: Math.max(original.size.height, current.size.height),
  };
}

function describeLayer(layer: ImageLayer): string {
  const bytes = formatBytes(layer.image.byteLength);
  return layer.size ? `${layer.size.width} × ${layer.size.height} · ${bytes}` : bytes;
}
