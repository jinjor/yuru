import { useEffect } from "react";
import { createPortal } from "react-dom";
import "./Modal.css";

interface ModalProps {
  onClose: () => void;
  topOffset: number;
  children: React.ReactNode;
}

// アプリ全体で使う、背面を覆うダイアログの土台。
// 背景クリックと Escape のどちらでも onClose を呼ぶので、閉じてよいかの判断は
// 呼び出し側が onClose の中で行う。どこから開いても、開いた場所の重なり順に
// 閉じ込められないよう、body の直下に描く。
export function Modal({ onClose, topOffset, children }: ModalProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose]);

  return createPortal(
    <div className="modal" style={{ paddingTop: topOffset }}>
      <div className="modal-backdrop" onClick={onClose} />
      <div className="modal-content">{children}</div>
    </div>,
    document.body,
  );
}
