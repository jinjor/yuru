import type { AppErrorNotice, AppErrorSeverity } from "../../../shared/errors.js";
import { formatAppError, type AppError } from "./app-error.js";

const MAX_ERRORS = 25;

interface ErrorsDependencies {
  onNoticesChanged(): void;
}

function logNotice(severity: AppErrorSeverity, error: AppError): void {
  const log = severity === "error" ? console.error : console.warn;
  if (error.detail) {
    log(`[Yuru] ${error.message}`, error.detail);
    return;
  }
  log(`[Yuru] ${error.message}`);
}

export class Errors {
  private readonly dependencies: ErrorsDependencies;
  private readonly notices: AppErrorNotice[] = [];

  constructor(dependencies: ErrorsDependencies) {
    this.dependencies = dependencies;
  }

  formatAppError(error: unknown, options?: { command?: string }): AppError {
    return formatAppError(error, options);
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

  dismissErrorNotice(id: string): boolean {
    const index = this.notices.findIndex((notice) => notice.id === id);
    if (index === -1) {
      return false;
    }
    this.notices.splice(index, 1);
    this.dependencies.onNoticesChanged();
    return true;
  }

  clearErrorNotices(): boolean {
    if (this.notices.length === 0) {
      return false;
    }
    this.notices.length = 0;
    this.dependencies.onNoticesChanged();
    return true;
  }

  recordRendererError(message: string, detail: string | null): void {
    this.recordAppError({ code: "unknown", message, detail: detail ?? undefined });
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

    const newest = this.notices[0];
    if (
      newest &&
      newest.severity === severity &&
      newest.message === error.message &&
      newest.detail === error.detail
    ) {
      newest.count += 1;
      newest.timestamp = Date.now();
      this.dependencies.onNoticesChanged();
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
    this.dependencies.onNoticesChanged();
    return notice;
  }
}
