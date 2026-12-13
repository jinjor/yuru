import type { ReactNode } from "react";
import styles from "./preview.module.css";

interface DiffSideProps {
  // before / after などの見出し。片側だけを見せるときは null。
  label: string | null;
  // 中身の下に出す、大きさなどの補足。
  meta: string;
  children: ReactNode;
}

// before と after を並べるときの片側の枠。画像・音声・動画で共有し、違うのは中身の描き方だけ。
export function DiffSide({ label, meta, children }: DiffSideProps) {
  return (
    <div className={styles.diffSide} role="figure" aria-label={label ?? undefined}>
      {label && <div className={styles.diffSideLabel}>{label}</div>}
      {children}
      <div className={styles.diffSideMeta}>{meta}</div>
    </div>
  );
}
