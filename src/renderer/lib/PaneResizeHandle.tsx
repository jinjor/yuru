import type { MouseEvent as ReactMouseEvent } from "react";
import styles from "./PaneResizeHandle.module.css";

type PaneResizeOrientation = "vertical" | "horizontal";

const ORIENTATION_CLASSES: Record<PaneResizeOrientation, string> = {
  vertical: styles.vertical,
  horizontal: styles.horizontal,
};

interface PaneResizeHandleProps {
  orientation: PaneResizeOrientation;
  label: string;
  onResizeStart: (event: ReactMouseEvent<HTMLDivElement>) => void;
  className?: string;
}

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
