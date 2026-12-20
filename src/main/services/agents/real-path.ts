import fs from "fs";
import path from "path";

// Some providers realpath-resolve the working directory before recording it
// (e.g. /tmp becomes /private/tmp on macOS) while Yuru's worktree paths are not
// necessarily resolved, so cwd comparisons need both sides normalized.
export function normalizeRealPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}
