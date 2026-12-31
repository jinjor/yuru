import type { ReactNode } from "react";
import styles from "./DiffSideColumns.module.css";

interface DiffSideColumnsProps {
  children: ReactNode;
}

export function DiffSideColumns({ children }: DiffSideColumnsProps) {
  return <div className={styles.diffSideColumns}>{children}</div>;
}
