import styles from "./dragOverlay.module.css";

export function coverDuringDrag(cursor: string): () => void {
  const overlay = document.createElement("div");
  overlay.className = styles.dragOverlay;
  overlay.style.cursor = cursor;
  document.body.append(overlay);
  return () => {
    overlay.remove();
  };
}
