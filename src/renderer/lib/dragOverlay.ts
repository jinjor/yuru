import styles from "./dragOverlay.module.css";

// ドラッグの間だけ、画面全体を透明な要素で覆う。ポインタが iframe の上に来ると、move も up も
// iframe の中へ届いてこの document では受けられず、ドラッグを終えられなくなるため。
// カーソルは覆いが決めるので、ドラッグ中に見せるものを渡す。戻り値で覆いを外す。
export function coverDuringDrag(cursor: string): () => void {
  const overlay = document.createElement("div");
  overlay.className = styles.dragOverlay;
  overlay.style.cursor = cursor;
  document.body.append(overlay);
  return () => {
    overlay.remove();
  };
}
