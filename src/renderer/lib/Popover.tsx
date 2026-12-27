import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import styles from "./Popover.module.css";

export interface PopoverAnchor {
  x: number;
  y: number;
  align: "start" | "end";
}

interface PopoverProps {
  anchor: PopoverAnchor;
  heading: string;
  onClose: () => void;
  children: ReactNode;
}

const VIEWPORT_MARGIN = 8;

export function Popover({ anchor, heading, onClose, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const rect = element.getBoundingClientRect();
    const preferredLeft = anchor.align === "start" ? anchor.x : anchor.x - rect.width;
    setPosition({
      left: Math.max(
        VIEWPORT_MARGIN,
        Math.min(preferredLeft, window.innerWidth - rect.width - VIEWPORT_MARGIN),
      ),
      top: Math.max(
        VIEWPORT_MARGIN,
        Math.min(anchor.y, window.innerHeight - rect.height - VIEWPORT_MARGIN),
      ),
    });
  }, [anchor]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (ref.current?.contains(target)) {
        return;
      }
      onClose();
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      className={styles.popover}
      role="dialog"
      aria-label={heading}
      style={{
        left: position?.left ?? anchor.x,
        top: position?.top ?? anchor.y,
        visibility: position ? "visible" : "hidden",
      }}
    >
      <div className={styles.popoverHeading}>{heading}</div>
      {children}
    </div>,
    document.body,
  );
}
