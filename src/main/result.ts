import type { Result } from "../shared/result.js";

export function ok<T>(data: T): Result<T, never> {
  return { ok: true, data };
}

export function fail<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
