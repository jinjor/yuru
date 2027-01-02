import fs from "fs";
import { isErrnoException } from "../../infra/errno.js";
import { normalizeRelativePath, resolvePathUnderRoot } from "../../infra/path.js";

const CHANGE_BATCH_MS = 120;

export function watchDirectory(
  rootPath: string,
  relativePath: string,
  onChange: () => void,
  onWatchFailure?: (error: unknown) => void,
): () => void {
  const absolutePath = resolvePathUnderRoot(rootPath, normalizeRelativePath(relativePath));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let watcher: fs.FSWatcher;
  try {
    watcher = fs.watch(absolutePath, () => {
      if (timer) {
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        onChange();
      }, CHANGE_BATCH_MS);
    });
  } catch (error) {
    if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return () => {};
    }
    if (onWatchFailure) {
      onWatchFailure(error);
      return () => {};
    }
    throw error;
  }
  const close = (): void => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    watcher.close();
  };
  watcher.on("error", close);
  return close;
}
