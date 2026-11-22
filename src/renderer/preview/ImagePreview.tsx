import { useEffect, useState } from "react";
import type { GitDiffScope } from "../../shared/changes";
import type { PreviewSide } from "../../shared/preview";
import { formatBytes } from "../utils/format";
import { resultDataOrNull } from "../utils/result";
import { EmptyState } from "../ui/EmptyState";
import { previewFileUrl } from "./fileUrl";
import { useLive } from "../utils/useLive";

interface ImagePreviewProps {
  path: string;
  // Changes pane から選んだ時だけ入る scope。なしは HEAD ↔ 作業ツリーの合算 diff。
  scope?: GitDiffScope;
  worktreeId: string;
  // 中身が動きうるファイルか。差分テキストと同じ判定で、同じ間隔で追従する。
  poll: boolean;
}

// 画像の自然サイズ (px)。デコードできない画像は null になる。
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

export default function ImagePreview({ path, scope, worktreeId, poll }: ImagePreviewProps) {
  const live = useLive("preview:mediaDocument", worktreeId, path, scope ?? null, poll);
  const document = live.value === undefined ? null : resultDataOrNull(live.value);
  // 表示に使う、測り終えた画像。どの購読で届いた中身かと対で持つ。
  const subscriptionKey = JSON.stringify([worktreeId, path, scope ?? null, poll]);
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
    // 自然サイズは <img> に読ませて測る。両側そろってから出して、表示後の寸法変化を避ける。
    void Promise.all([toLayer(document.original), toLayer(document.current)]).then(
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

  // ファイルや scope が変わったら前の画像を残さない。ヘッダのファイル名と Reviewed は
  // 新しい選択に進むので、古い画像を出したままにすると
  // 「別のファイルを見ながらこのファイルを Reviewed にする」ことができてしまう。
  // 隠れていた画面に戻ったときも、新しい中身が届くまでは古い画像を表示しない。
  // 同じ購読の中で中身が変わったときは、測り終えるまで前の画像を出し続ける。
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

  // 片側だけ = 追加または削除。中身が同じなら差分ではない。どちらも 1 枚で見せる。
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
      <div className="image-preview">
        <ImageSideView
          layer={layer}
          box={layer.size}
          label={original === null ? "Added" : current === null ? "Deleted" : null}
        />
      </div>
    );
  }

  const box = combinedSize(original, current);
  return (
    <div className="image-preview">
      <div className="diff-side-columns">
        <ImageSideView layer={original} box={box} label="Before" />
        <ImageSideView layer={current} box={box} label="After" />
      </div>
    </div>
  );
}

function ImageSideView({
  layer,
  box,
  label,
}: {
  layer: ImageLayer;
  // 両側を同じ倍率で見せるための共通の座標系。null なら自然サイズが分からないので成り行きで置く。
  box: ImageSize | null;
  label: string | null;
}) {
  return (
    <div className="diff-side">
      {label && <div className={`diff-side-label ${label.toLowerCase()}`}>{label}</div>}
      {box && layer.size ? (
        <div
          className="image-stage"
          style={{
            // 拡大はせず、パネルが狭いときだけ縮める。
            width: `min(100%, ${box.width}px)`,
            aspectRatio: `${box.width} / ${box.height}`,
          }}
        >
          {/* box に対する相対サイズで左上に置く。寸法が違っても倍率がそろい、差がそのまま見える。 */}
          <img
            className="image-layer"
            src={previewFileUrl(layer.image)}
            alt=""
            style={{
              width: `${(layer.size.width / box.width) * 100}%`,
              height: `${(layer.size.height / box.height) * 100}%`,
            }}
          />
        </div>
      ) : (
        <div className="image-stage auto">
          <img className="image-auto" src={previewFileUrl(layer.image)} alt="" />
        </div>
      )}
      <div className="diff-side-meta">{describeLayer(layer)}</div>
    </div>
  );
}

async function toLayer(image: PreviewSide | null): Promise<ImageLayer | null> {
  if (image === null) {
    return null;
  }
  return { image, size: await loadImageSize(previewFileUrl(image)) };
}

// デコードできない画像と、幅・高さを持たない画像は null (寸法を出さず、倍率もそろえない)。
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

function combinedSize(original: ImageLayer, current: ImageLayer): ImageSize | null {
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
