import { AlertTriangle, CircleAlert, X } from "lucide-react";
import type { AppErrorNotice, AppErrorSeverity } from "../../../shared/errors";
import { Button } from "../../lib/Button";
import { EmptyState } from "../../lib/EmptyState";
import { IconButton } from "../../lib/IconButton";
import { Modal } from "../../lib/Modal";
import { invoke } from "../../lib/ipc";
import styles from "./ErrorsRow.module.css";

interface ErrorLogModalProps {
  notices: AppErrorNotice[];
  onClose: () => void;
}

function formatNoticeTime(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}:${pad(date.getSeconds())}`;
}

const SEVERITY_CLASSES: Record<AppErrorSeverity, string> = {
  error: styles.error,
  warning: styles.warning,
};

export function ErrorLogModal({ notices, onClose }: ErrorLogModalProps) {
  const errorCount = notices.filter((notice) => notice.severity === "error").length;
  const warningCount = notices.length - errorCount;

  return (
    <Modal label="Errors" onClose={onClose} topOffset={120}>
      <div className={styles.errorLog}>
        <div className={styles.errorLogHeader}>
          <span className={styles.errorLogTitle}>Errors</span>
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
          <div className={styles.errorLogHeaderActions}>
            {notices.length > 0 && (
              <Button onClick={() => void invoke("errors:clear")}>Clear all</Button>
            )}
            <IconButton label="Close" onClick={onClose}>
              <X size={14} strokeWidth={2} />
            </IconButton>
          </div>
        </div>
        {notices.length === 0 ? (
          <EmptyState>No errors</EmptyState>
        ) : (
          <div className={styles.errorLogList} role="list">
            {notices.map((notice) => (
              <div key={notice.id} className={styles.errorLogRow} role="listitem">
                <span className={styles.errorLogTime}>{formatNoticeTime(notice.timestamp)}</span>
                <span className={`${styles.errorLogSev} ${SEVERITY_CLASSES[notice.severity]}`}>
                  {notice.count > 1 ? (
                    <span className={styles.errorLogCountPill}>{notice.count}</span>
                  ) : notice.severity === "error" ? (
                    <CircleAlert size={12} strokeWidth={2} aria-hidden="true" />
                  ) : (
                    <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
                  )}
                </span>
                <span className={styles.errorLogBody}>
                  <span className={styles.errorLogMessage}>{notice.message}</span>
                  {notice.detail && <span className={styles.errorLogDetail}>{notice.detail}</span>}
                </span>
                <IconButton
                  className={styles.errorLogDismissBtn}
                  label="Dismiss"
                  onClick={() => void invoke("errors:dismiss", notice.id)}
                  size="sm"
                >
                  <X size={12} strokeWidth={2} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
