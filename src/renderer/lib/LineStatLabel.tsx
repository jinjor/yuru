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
    <span
      className={[styles.lineStatLabel, className ?? ""].filter((name) => name !== "").join(" ")}
    >
      {lineStat.added > 0 && <span className={styles.lineStatLabelAdded}>+{lineStat.added}</span>}
      {lineStat.deleted > 0 && (
        <span className={styles.lineStatLabelDeleted}>-{lineStat.deleted}</span>
      )}
    </span>
  );
}
