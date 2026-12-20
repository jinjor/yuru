import {
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import styles from "./Popover.module.css";

// 出す場所。x, y は画面 (viewport) の座標。start は x から右へ、end は x に右端をそろえる。
export interface PopoverAnchor {
  x: number;
  y: number;
  align: "start" | "end";
}

interface PopoverProps {
  anchor: PopoverAnchor;
  heading: string;
  // 外側のクリックとみなさない要素。開閉を切り替えるボタンを渡すと、押したときに閉じて
  // すぐ開き直すことがない。
  ignoreOutsideRef?: RefObject<HTMLElement | null>;
  onClose: () => void;
  width?: number;
  children: ReactNode;
}

const VIEWPORT_MARGIN = 8;

// 見出し付きの小さな浮き窓。外側のクリックと Escape で閉じる。画面からはみ出さないよう、
// 描いた大きさを測ってから位置を寄せる。
export function Popover({
  anchor,
  heading,
  ignoreOutsideRef,
  onClose,
  width,
  children,
}: PopoverProps) {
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
      if (ref.current?.contains(target) || ignoreOutsideRef?.current?.contains(target)) {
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
  }, [ignoreOutsideRef, onClose]);

  return createPortal(
    <div
      ref={ref}
      className={styles.popover}
      role="dialog"
      aria-label={heading}
      style={{
        width,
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
