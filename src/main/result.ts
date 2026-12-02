import type { Result } from "../shared/result.js";

export function ok<T>(data: T): Result<T, never> {
  return { ok: true, data };
}

// 失敗の中身は、受け取る側が決めた形にする。
export function fail<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
