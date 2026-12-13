import { coverDuringDrag } from "./dragOverlay";
import "./layout.css";

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

// 分割線のドラッグ。
export function runPointerDrag(cursor: string, onMove: (event: MouseEvent) => void): void {
  const previousUserSelect = document.body.style.userSelect;
  document.body.style.userSelect = "none";
  const uncover = coverDuringDrag(cursor);

  const stopDragging = (): void => {
    document.body.style.userSelect = previousUserSelect;
    uncover();
    window.removeEventListener("mousemove", onMove);
    window.removeEventListener("mouseup", stopDragging);
  };

  window.addEventListener("mousemove", onMove);
  window.addEventListener("mouseup", stopDragging);
}
