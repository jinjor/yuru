import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import type { AppErrorNotice } from "../../shared/errors";
import { ErrorLogModal } from "./ErrorLogModal";
import { useLive } from "../lib/useLive";
import styles from "./errors.module.css";

// 最初の値が届くまでの空の一覧。描画のたびに別の配列にならないよう、1 つを使い回す。
const noErrorNotices: AppErrorNotice[] = [];

// サイドバー下部の Errors 行。error center に残ったエラーと警告の数を出し、押すと一覧を開く。
export function ErrorsRow() {
  const notices = useLive("errors").value ?? noErrorNotices;
  const [isLogOpen, setIsLogOpen] = useState(false);
  const errorCount = notices.filter((notice) => notice.severity === "error").length;
  const warningCount = notices.length - errorCount;

  return (
    <>
      <button
        type="button"
        className={`${styles.sidebarErrorsRow}${errorCount > 0 ? ` ${styles.hasErrors}` : ""}`}
        onClick={() => setIsLogOpen(true)}
      >
        <AlertTriangle size={12} strokeWidth={2} aria-hidden="true" />
        <span>Errors</span>
        <span className={styles.sidebarErrorsBadges}>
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
