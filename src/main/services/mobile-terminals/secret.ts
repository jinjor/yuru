import { createHash, timingSafeEqual } from "node:crypto";

export function isSameSecret(actual: string, expected: string): boolean {
  return timingSafeEqual(hashSecret(actual), hashSecret(expected));
}

function hashSecret(secret: string): Buffer {
  return createHash("sha256").update(secret).digest();
}
