import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { AppErrorNotice } from "../../../shared/errors";
import { ErrorLogModal } from "./ErrorLogModal";
import { useLive } from "../../lib/useLive";
import styles from "./ErrorsRow.module.css";

const noErrorNotices: AppErrorNotice[] = [];

export function ErrorsRow() {
  const notices = useLive("errors").value ?? noErrorNotices;
  const [isLogOpen, setIsLogOpen] = useState(false);
  const errorCount = notices.filter((notice) => notice.severity === "error").length;
  const warningCount = notices.length - errorCount;

  return (
    <>
      <button
        type="button"
        className={`${styles.errorsRow}${errorCount > 0 ? ` ${styles.hasErrors}` : ""}`}
        onClick={() => setIsLogOpen(true)}
      >
        <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
        <span>Errors</span>
        <span className={styles.errorsBadges}>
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
      </button>
      {isLogOpen && <ErrorLogModal notices={notices} onClose={() => setIsLogOpen(false)} />}
    </>
  );
}
