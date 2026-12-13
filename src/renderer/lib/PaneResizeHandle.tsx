import type { MouseEvent as ReactMouseEvent } from "react";
import styles from "./PaneResizeHandle.module.css";

// vertical は左右の pane の間に立つ縦の仕切り、horizontal は上下の間に寝る横の仕切り。
type PaneResizeOrientation = "vertical" | "horizontal";

const ORIENTATION_CLASSES: Record<PaneResizeOrientation, string> = {
  vertical: styles.vertical,
  horizontal: styles.horizontal,
};

interface PaneResizeHandleProps {
  orientation: PaneResizeOrientation;
  // 読み上げ用の名前。何の大きさを変えるかを書く (例: Resize sidebar)。
  label: string;
  onResizeStart: (event: ReactMouseEvent<HTMLDivElement>) => void;
  // その場所だけの見た目 (重なり順など) を足すときに渡す。
  className?: string;
}

// 隣り合う pane の大きさを、ドラッグで変える仕切り。ドラッグ中の処理は runPointerDrag を使う。
export function PaneResizeHandle({
  orientation,
  label,
  onResizeStart,
  className,
}: PaneResizeHandleProps) {
  return (
    <div
      className={[styles.paneResizeHandle, ORIENTATION_CLASSES[orientation], className ?? ""]
        .filter((name) => name !== "")
        .join(" ")}
      onMouseDown={onResizeStart}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
    />
  );
}
