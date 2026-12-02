import type { Result } from "../../shared/result";

export function resultDataOrNull<T>(result: Result<T, unknown>): T | null {
  return result.ok ? result.data : null;
}
