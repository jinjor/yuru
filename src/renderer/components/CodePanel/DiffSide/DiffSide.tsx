import type { ReactNode } from "react";
import styles from "./DiffSide.module.css";

interface DiffSideProps {
  label: string | null;
  meta: string;
  children: ReactNode;
}

export function DiffSide({ label, meta, children }: DiffSideProps) {
  return (
    <div className={styles.diffSide} role="figure" aria-label={label ?? undefined}>
      {label && <div className={styles.diffSideLabel}>{label}</div>}
      {children}
      <div className={styles.diffSideMeta}>{meta}</div>
    </div>
  );
}
