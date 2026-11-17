import type { AppError } from "../../shared/errors.js";
import type { Result } from "../../shared/ipc.js";
import { recordAppError, recordAppWarning } from "./center.js";

export function ok<T>(data: T): Result<T> {
  return {
    ok: true,
    data,
  };
}

export function fail<T>(error: AppError): Result<T> {
  return {
    ok: false,
    error,
  };
}

// 利用者の操作の失敗。エラーログにも残す。
export function failAndReport<T>(error: AppError): Result<T> {
  recordAppError(error);
  return fail(error);
}

// 利用者の作業を止めない失敗。warning としてエラーログに残す。
export function failAndWarn<T>(error: AppError): Result<T> {
  recordAppWarning(error);
  return fail(error);
}
