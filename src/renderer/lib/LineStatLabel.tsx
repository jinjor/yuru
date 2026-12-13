import type { GitLineStat } from "../../shared/changes";
import styles from "./LineStatLabel.module.css";

interface LineStatLabelProps {
  lineStat: GitLineStat;
  // その場所だけの見た目 (並べ方など) を足すときに渡す。
  className?: string;
}

export function LineStatLabel({ lineStat, className }: LineStatLabelProps) {
  if (lineStat.added === 0 && lineStat.deleted === 0) {
    return null;
  }
  return (
    <span className={[styles.lineStat, className ?? ""].filter((name) => name !== "").join(" ")}>
      {lineStat.added > 0 && <span className={styles.lineStatAdded}>+{lineStat.added}</span>}
      {lineStat.deleted > 0 && <span className={styles.lineStatDeleted}>-{lineStat.deleted}</span>}
    </span>
  );
}
