import styles from "./ErrorCountBadges.module.css";

interface ErrorCountBadgesProps {
  errorCount: number;
  warningCount: number;
  className?: string;
}

export function ErrorCountBadges({ errorCount, warningCount, className }: ErrorCountBadgesProps) {
  if (errorCount === 0 && warningCount === 0) {
    return null;
  }
  return (
    <span className={[styles.errorCountBadges, className ?? ""].filter(Boolean).join(" ")}>
      {errorCount > 0 && (
        <span className={styles.errorCountBadge} aria-label={`${errorCount} errors`}>
          {errorCount}
        </span>
      )}
      {warningCount > 0 && (
        <span
          className={`${styles.errorCountBadge} ${styles.warning}`}
          aria-label={`${warningCount} warnings`}
        >
          {warningCount}
        </span>
      )}
    </span>
  );
}
