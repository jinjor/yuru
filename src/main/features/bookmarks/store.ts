import fs from "fs";
import path from "path";
import type { Bookmark } from "../../../shared/bookmarks.js";
import { getYuruHome } from "../../yuru-paths.js";

interface BookmarkStore {
  worktrees: Record<string, Bookmark[]>;
}

const storePath = () => path.join(getYuruHome(), "bookmarks.json");

function loadStore(): BookmarkStore {
  if (!fs.existsSync(storePath())) {
    return { worktrees: {} };
  }
  const value = JSON.parse(fs.readFileSync(storePath(), "utf8")) as {
    worktrees?: unknown;
  };
  if (!value.worktrees || typeof value.worktrees !== "object" || Array.isArray(value.worktrees)) {
    throw new Error("Bookmarks must contain a worktrees object.");
  }
  for (const bookmarks of Object.values(value.worktrees)) {
    if (
      !Array.isArray(bookmarks) ||
      bookmarks.some(
        (bookmark) =>
          !bookmark ||
          typeof bookmark !== "object" ||
          typeof bookmark.url !== "string" ||
          typeof bookmark.title !== "string" ||
          (bookmark.kind !== undefined && bookmark.kind !== "image"),
      )
    ) {
      throw new Error("Bookmarks must contain URL and title strings.");
    }
  }
  return value as BookmarkStore;
}

function saveStore(store: BookmarkStore): void {
  fs.mkdirSync(path.dirname(storePath()), { recursive: true });
  fs.writeFileSync(storePath(), `${JSON.stringify(store, null, 2)}\n`);
}

export function loadBookmarks(worktreePath: string): Bookmark[] {
  return loadStore().worktrees[path.resolve(worktreePath)] ?? [];
}

// 全 worktree のブックマーク。ステータスのポーリングが tick ごとに全体を見るので、
// worktree ごとに読み直さずに 1 回で済ませる。キーは path.resolve 済みの worktree path。
export function loadAllBookmarks(): Map<string, Bookmark[]> {
  return new Map(Object.entries(loadStore().worktrees));
}

export function addBookmarks(worktreePath: string, urls: readonly string[]): Bookmark[] {
  const store = loadStore();
  const key = path.resolve(worktreePath);
  const bookmarks = store.worktrees[key] ?? [];
  const known = new Set(bookmarks.map(({ url }) => url));
  const added = urls.flatMap((url) => {
    if (known.has(url)) {
      return [];
    }
    known.add(url);
    return [{ url, title: url }];
  });
  if (added.length > 0) {
    store.worktrees[key] = [...bookmarks, ...added];
    saveStore(store);
  }
  return added;
}

// 貼り付けた画像。URL 由来のリンクと違って実体が 1 件ずつ別ファイルなので、重複判定はしない。
export function addImageBookmark(worktreePath: string, url: string, title: string): void {
  const store = loadStore();
  const key = path.resolve(worktreePath);
  store.worktrees[key] = [...(store.worktrees[key] ?? []), { url, title, kind: "image" }];
  saveStore(store);
}

// 消した Bookmark を返す。画像が抱えている実体ファイルの後始末は呼び出し側が行う。
export function removeBookmark(worktreePath: string, url: string): Bookmark | null {
  const store = loadStore();
  const key = path.resolve(worktreePath);
  const existing = store.worktrees[key];
  const removed = existing?.find((bookmark) => bookmark.url === url);
  if (!existing || !removed) {
    return null;
  }
  const bookmarks = existing.filter((bookmark) => bookmark.url !== url);
  if (bookmarks.length > 0) {
    store.worktrees[key] = bookmarks;
  } else {
    delete store.worktrees[key];
  }
  saveStore(store);
  return removed;
}

export function updateBookmarkTitle(worktreePath: string, url: string, title: string): boolean {
  return updateBookmarkTitles([{ worktreePath, url, title }]);
}

// まとめて書けるようにしてあるのは、ポーリングが 1 回の tick で複数の title を
// 更新しうるため。1 度の読み書きで済ませる。
export function updateBookmarkTitles(
  updates: readonly { worktreePath: string; url: string; title: string }[],
): boolean {
  if (updates.length === 0) {
    return false;
  }
  const store = loadStore();
  let changed = false;
  for (const { worktreePath, url, title } of updates) {
    const bookmark = store.worktrees[path.resolve(worktreePath)]?.find(
      (entry) => entry.url === url,
    );
    if (bookmark && bookmark.title !== title) {
      bookmark.title = title;
      changed = true;
    }
  }
  if (changed) {
    saveStore(store);
  }
  return changed;
}

export function removeBookmarks(worktreePath: string): Bookmark[] {
  const store = loadStore();
  const key = path.resolve(worktreePath);
  const removed = store.worktrees[key];
  if (!removed) {
    return [];
  }
  delete store.worktrees[key];
  saveStore(store);
  return removed;
}
