import type { Result } from "../../shared/result";

export function getResultDataOrNull<T>(result: Result<T, unknown>): T | null {
  return result.ok ? result.data : null;
}
