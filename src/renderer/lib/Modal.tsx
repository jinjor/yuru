import { useEffect } from "react";
import { createPortal } from "react-dom";
import styles from "./Modal.module.css";

interface ModalProps {
  // ダイアログの読み上げ用の名前。見出しがあれば、その文言を渡す。
  label: string;
  onClose: () => void;
  topOffset: number;
  children: React.ReactNode;
}

// アプリ全体で使う、背面を覆うダイアログの土台。
// 背景クリックと Escape のどちらでも onClose を呼ぶので、閉じてよいかの判断は
// 呼び出し側が onClose の中で行う。どこから開いても、開いた場所の重なり順に
// 閉じ込められないよう、body の直下に描く。
export function Modal({ label, onClose, topOffset, children }: ModalProps) {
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
    <div className={styles.modal} style={{ paddingTop: topOffset }}>
      <div className={styles.modalBackdrop} onClick={onClose} />
      <div className={styles.modalContent} role="dialog" aria-modal="true" aria-label={label}>
        {children}
      </div>
    </div>,
    document.body,
  );
}
