import fs from "fs";
import { isErrnoException } from "../../infra/errno.js";

export type RateLimitStopMark = "stopped" | "moved-on";

const TAIL_BYTES = 256 * 1024;

export async function isStoppedAtRateLimit(
  filePath: string,
  classifyLine: (line: string) => RateLimitStopMark | null,
): Promise<boolean> {
  const lines = await readTailLines(filePath);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const mark = classifyLine(lines[index]);
    if (mark !== null) {
      return mark === "stopped";
    }
  }
  return false;
}

async function readTailLines(filePath: string): Promise<string[]> {
  let handle: fs.promises.FileHandle;
  try {
    handle = await fs.promises.open(filePath, "r");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, TAIL_BYTES);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await handle.read(buffer, 0, length, size - length);
    const lines = buffer.subarray(0, bytesRead).toString("utf-8").split("\n");
    return size > length ? lines.slice(1) : lines;
  } finally {
    await handle.close();
  }
}
