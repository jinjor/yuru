import type { AppErrorNotice, AppErrorSeverity } from "../../../shared/errors.js";
import type { Result } from "../../../shared/result.js";
import { fail } from "../../result.js";
import { toAppError, type AppError } from "./app-error.js";

const MAX_ERRORS = 25;

interface ErrorsDependencies {
  // 記録が変わった (追加・まとめ・削除・全消去)。
  noticesChanged(): void;
}

function logNotice(severity: AppErrorSeverity, error: AppError): void {
  const log = severity === "error" ? console.error : console.warn;
  if (error.detail) {
    log(`[Yuru] ${error.message}`, error.detail);
    return;
  }
  log(`[Yuru] ${error.message}`);
}

// Yuru の main で起きた失敗と警告の記録。直近の分を持ち、画面に一覧で出す。
export class Errors {
  private readonly dependencies: ErrorsDependencies;
  private readonly notices: AppErrorNotice[] = [];

  constructor(dependencies: ErrorsDependencies) {
    this.dependencies = dependencies;
  }

  // 起きたエラーを、利用者に見せる形にする。
  toAppError(error: unknown, options?: { command?: string }): AppError {
    return toAppError(error, options);
  }

  listErrorNotices(): AppErrorNotice[] {
    return this.notices.map((notice) => ({ ...notice }));
  }

  recordAppError(error: AppError): AppErrorNotice {
    return this.record(error, "error");
  }

  recordAppWarning(error: AppError): AppErrorNotice {
    return this.record(error, "warning");
  }

  // 利用者の操作の失敗。エラーログにも残す。
  failAndReport(error: AppError): Result<never> {
    this.recordAppError(error);
    return fail(null);
  }

  // 利用者の作業を止めない失敗。warning としてエラーログに残す。
  failAndWarn(error: AppError): Result<never> {
    this.recordAppWarning(error);
    return fail(null);
  }

  dismissErrorNotice(id: string): boolean {
    const index = this.notices.findIndex((notice) => notice.id === id);
    if (index === -1) {
      return false;
    }
    this.notices.splice(index, 1);
    this.dependencies.noticesChanged();
    return true;
  }

  clearErrorNotices(): boolean {
    if (this.notices.length === 0) {
      return false;
    }
    this.notices.length = 0;
    this.dependencies.noticesChanged();
    return true;
  }

  // 画面で起きて main に届いたエラーを記録する。
  recordRendererError(message: string, detail?: string): void {
    this.recordAppError({ code: "unknown", message, detail });
  }

  recordRendererGone(reason: string, exitCode: number): void {
    this.recordAppError({
      code: "unknown",
      message: "The screen process crashed.",
      detail: `reason: ${reason}, exitCode: ${exitCode}`,
    });
  }

  recordWindowUnresponsive(): void {
    this.recordAppError({
      code: "unknown",
      message: "The screen became unresponsive.",
    });
  }

  private record(error: AppError, severity: AppErrorSeverity): AppErrorNotice {
    logNotice(severity, error);

    // 最新の行と同一内容なら新しい行を作らず 1 行にまとめる (DevTools と同じ「連続」の定義)。
    const newest = this.notices[0];
    if (
      newest &&
      newest.severity === severity &&
      newest.message === error.message &&
      newest.detail === error.detail
    ) {
      newest.count += 1;
      newest.timestamp = Date.now();
      this.dependencies.noticesChanged();
      return newest;
    }

    const notice: AppErrorNotice = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      severity,
      message: error.message,
      detail: error.detail,
      count: 1,
      timestamp: Date.now(),
    };
    this.notices.unshift(notice);
    if (this.notices.length > MAX_ERRORS) {
      this.notices.length = MAX_ERRORS;
    }
    this.dependencies.noticesChanged();
    return notice;
  }
}
