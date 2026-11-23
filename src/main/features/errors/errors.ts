import { recordAppError } from "../../errors/center.js";

// 画面で起きて main に届いたエラーを記録する。
export function recordRendererError(message: string, detail?: string): void {
  recordAppError({ code: "unknown", message, detail });
}

export function recordRendererGone(reason: string, exitCode: number): void {
  recordAppError({
    code: "unknown",
    message: "The screen process crashed.",
    detail: `reason: ${reason}, exitCode: ${exitCode}`,
  });
}

export function recordWindowUnresponsive(): void {
  recordAppError({
    code: "unknown",
    message: "The screen became unresponsive.",
  });
}
