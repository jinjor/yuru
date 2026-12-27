import { useEffect } from "react";
import { createPortal } from "react-dom";
import styles from "./Modal.module.css";

interface ModalProps {
  label: string;
  onClose: () => void;
  topOffset: number;
  children: React.ReactNode;
}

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
