import { coverDuringDrag } from "./dragOverlay";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

// 分割線のドラッグ。onEnd は離したときに呼ぶ (決まった大きさを残すときに使う)。
export function runPointerDrag(
  cursor: string,
  onMove: (event: MouseEvent) => void,
  onEnd?: () => void,
): void {
  const previousUserSelect = document.body.style.userSelect;
  document.body.style.userSelect = "none";
  const uncover = coverDuringDrag(cursor);

  const stopDragging = (): void => {
    document.body.style.userSelect = previousUserSelect;
    uncover();
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", stopDragging);
    onEnd?.();
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", stopDragging);
}
