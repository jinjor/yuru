import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { AppErrorNotice } from "../../../shared/errors";
import { ErrorCountBadges } from "./ErrorCountBadges";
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
        <ErrorCountBadges
          className={styles.errorsBadges}
          errorCount={errorCount}
          warningCount={warningCount}
        />
      </button>
      {isLogOpen && <ErrorLogModal notices={notices} onClose={() => setIsLogOpen(false)} />}
    </>
  );
}
