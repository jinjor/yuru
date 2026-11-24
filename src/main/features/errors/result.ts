import type { AppError } from "../../../shared/errors.js";
import type { Result } from "../../../shared/ipc.js";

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
