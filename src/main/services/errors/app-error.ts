import { isErrnoException } from "../../infra/errno.js";

// エラーログに記録する 1 件。
export interface AppError {
  code:
    | "command_not_found"
    | "command_failed"
    | "git_failed"
    | "filesystem_failed"
    | "invalid_path"
    | "unknown";
  message: string;
  detail?: string;
}

function errorDetail(error: unknown): string | undefined {
  if (error instanceof Error) {
    return error.message || undefined;
  }
  if (typeof error === "string") {
    return error || undefined;
  }
  return undefined;
}

function isFilesystemError(error: unknown): boolean {
  if (!isErrnoException(error)) {
    return false;
  }
  return (
    error.code === "EACCES" ||
    error.code === "ENOENT" ||
    error.code === "ENOTDIR" ||
    error.code === "EISDIR" ||
    error.code === "EPERM"
  );
}

function isCommandNotFound(error: unknown, detail?: string): boolean {
  if (isErrnoException(error) && error.code === "ENOENT") {
    return true;
  }

  if (!detail) {
    return false;
  }

  return (
    detail.includes("ENOENT") ||
    detail.includes("posix_spawn failed") ||
    detail.includes("No such file or directory")
  );
}

export function formatAppError(error: unknown, options?: { command?: string }): AppError {
  const detail = errorDetail(error);

  if (detail === "Invalid path") {
    return {
      code: "invalid_path",
      message: "Invalid path.",
    };
  }

  if (options?.command && isCommandNotFound(error, detail)) {
    return {
      code: "command_not_found",
      message: `Yuru could not find the ${options.command} command.`,
      detail,
    };
  }

  if (options?.command === "git") {
    const message = detail || "Git command failed.";
    return {
      code: "git_failed",
      message,
    };
  }

  if (options?.command) {
    const message = detail || `${options.command} failed.`;
    return {
      code: "command_failed",
      message,
    };
  }

  if (isFilesystemError(error)) {
    const message = detail || "Filesystem operation failed.";
    return {
      code: "filesystem_failed",
      message,
    };
  }

  if (error instanceof Error && typeof error.cause === "string" && error.cause.length > 0) {
    return {
      code: "unknown",
      message: error.message || "Unknown error.",
      detail: error.cause,
    };
  }

  const message = detail || "Unknown error.";
  return {
    code: "unknown",
    message,
  };
}
