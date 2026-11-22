import fs from "fs";
import { isErrnoException } from "../../infra/errno.js";
import { normalizeRelativePath, resolvePathUnderRoot } from "./utils.js";

// 監視を頼まれるまでの間に消えたディレクトリ (ディレクトリでなくなったものを含む) は null。
function watchDirectory(absolutePath: string, listener: () => void): fs.FSWatcher | null {
  try {
    return fs.watch(absolutePath, listener);
  } catch (error) {
    if (isErrnoException(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return null;
    }
    throw error;
  }
}

interface DirectoryWatcher {
  watcher: fs.FSWatcher;
  onChange: () => void;
}

// Files のツリーの監視。表示しているディレクトリを 1 つずつ監視し、変わったら知らせる。
// 続けて起きた変更は、少し待ってからまとめて知らせる。
export class FileTreeWatcher {
  // ルートの絶対パス → ルートからの相対パス → 監視。
  private readonly roots = new Map<string, Map<string, DirectoryWatcher>>();
  // まだ通知していない変更のあったディレクトリ。ルートの絶対パス → ルートからの相対パス。
  private readonly pendingChanges = new Map<string, Set<string>>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  // rootPath の下の relativePath のディレクトリを監視し、変わったら onChange を呼ぶ。
  // 返す関数で監視をやめる。無いディレクトリは監視しない。
  watch(rootPath: string, relativePath: string, onChange: () => void): () => void {
    const watchedPath = normalizeRelativePath(relativePath);
    const watcher = watchDirectory(resolvePathUnderRoot(rootPath, watchedPath), () => {
      this.scheduleEmit(rootPath, watchedPath);
    });
    if (!watcher) {
      return () => {};
    }
    const entry = { watcher, onChange };
    // 監視できなくなったディレクトリ (消えた場合など) は監視をやめる。消えたことは、
    // 親の変更を受けて読み直したときに分かる。
    watcher.on("error", () => {
      this.closeWatcher(rootPath, watchedPath, entry);
    });
    const watchers = this.roots.get(rootPath) ?? new Map<string, DirectoryWatcher>();
    const previous = watchers.get(watchedPath);
    if (previous) {
      this.closeWatcher(rootPath, watchedPath, previous);
    }
    watchers.set(watchedPath, entry);
    this.roots.set(rootPath, watchers);
    return () => {
      this.closeWatcher(rootPath, watchedPath, entry);
    };
  }

  stopRoot(rootPath: string): void {
    for (const [relativePath, entry] of Array.from(this.roots.get(rootPath) ?? [])) {
      this.closeWatcher(rootPath, relativePath, entry);
    }
  }

  stop(): void {
    for (const rootPath of Array.from(this.roots.keys())) {
      this.stopRoot(rootPath);
    }
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private scheduleEmit(rootPath: string, relativePath: string): void {
    const pendingPaths = this.pendingChanges.get(rootPath) ?? new Set<string>();
    pendingPaths.add(relativePath);
    this.pendingChanges.set(rootPath, pendingPaths);
    if (this.flushTimer) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      const changes = Array.from(this.pendingChanges);
      this.pendingChanges.clear();
      for (const [changedRoot, changedPaths] of changes) {
        for (const changedPath of changedPaths) {
          this.roots.get(changedRoot)?.get(changedPath)?.onChange();
        }
      }
    }, 120);
  }

  // 監視をやめたディレクトリの未通知の変更も捨てる。空になったルートは消す。
  // entry がもう別の監視に置き換わっていれば何もしない。
  private closeWatcher(rootPath: string, relativePath: string, entry: DirectoryWatcher): void {
    const watchers = this.roots.get(rootPath);
    if (watchers?.get(relativePath) !== entry) {
      return;
    }
    entry.watcher.close();
    watchers.delete(relativePath);
    if (watchers.size === 0) {
      this.roots.delete(rootPath);
    }
    const pendingPaths = this.pendingChanges.get(rootPath);
    pendingPaths?.delete(relativePath);
    if (pendingPaths?.size === 0) {
      this.pendingChanges.delete(rootPath);
    }
  }
}
