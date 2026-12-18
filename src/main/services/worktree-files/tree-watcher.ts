import fs from "fs";
import { isErrnoException } from "../../infra/errno.js";
import { normalizeRelativePath, resolvePathUnderRoot } from "./utils.js";

// 続けて起きた変更を、まとめて知らせるまで待つ時間。
const CHANGE_BATCH_MS = 120;

// Files のツリーに出ているディレクトリ 1 つの監視。変わったら、続けて起きた変更を少し待って
// まとめてから onChange を呼ぶ。返す関数で監視をやめる。無いディレクトリ (ディレクトリで
// なくなったものを含む) は監視しない。
export function watchTreeDirectory(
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
      // EMFILE 等で監視だけ始められないときは警告にとどめ、ディレクトリの一覧取得は通す。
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
  // 監視できなくなったディレクトリ (消えた場合など) は監視をやめる。消えたことは、親の変更を
  // 受けて読み直したときに分かる。
  watcher.on("error", close);
  return close;
}
