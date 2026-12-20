import path from "path";
import type { Bookmark } from "../../../shared/bookmarks.js";
import { readJsonFile, writeJsonFile } from "../../infra/json-file.js";
import { getYuruHome } from "../../yuru-paths.js";

// topic ごとのブックマーク。v1 の Yuru が worktree ごとに書く bookmarks.json とは別のファイル。
interface BookmarkStore {
  topics: Record<string, Bookmark[]>;
}

const storePath = () => path.join(getYuruHome(), "topic-bookmarks.json");

function isStoredBookmark(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const bookmark = value as { url?: unknown; title?: unknown; kind?: unknown };
  return (
    typeof bookmark.url === "string" &&
    typeof bookmark.title === "string" &&
    (bookmark.kind === undefined || bookmark.kind === "image" || bookmark.kind === "file")
  );
}

function loadStore(): BookmarkStore {
  const value = readJsonFile(storePath()) as { topics?: unknown } | null;
  if (value === null) {
    return { topics: {} };
  }
  if (!value.topics || typeof value.topics !== "object" || Array.isArray(value.topics)) {
    throw new Error("Bookmarks must contain a topics object.");
  }
  for (const bookmarks of Object.values(value.topics)) {
    if (!Array.isArray(bookmarks) || !bookmarks.every(isStoredBookmark)) {
      throw new Error("Bookmarks must contain URL and title strings.");
    }
  }
  return value as BookmarkStore;
}

function saveStore(store: BookmarkStore): void {
  writeJsonFile(storePath(), store);
}

export function loadBookmarks(topicId: string): Bookmark[] {
  return loadStore().topics[topicId] ?? [];
}

// 全 topic のブックマーク。ステータスのポーリングが tick ごとに全体を見るので、topic ごとに
// 読み直さずに 1 回で済ませる。
export function loadAllBookmarks(): Map<string, Bookmark[]> {
  return new Map(Object.entries(loadStore().topics));
}

// 増やしたブックマークを返す。同じ url のブックマークがあれば増やさない。
export function addBookmarks(topicId: string, bookmarks: readonly Bookmark[]): Bookmark[] {
  const store = loadStore();
  const existing = store.topics[topicId] ?? [];
  const known = new Set(existing.map(({ url }) => url));
  const added = bookmarks.filter((bookmark) => {
    if (known.has(bookmark.url)) {
      return false;
    }
    known.add(bookmark.url);
    return true;
  });
  if (added.length > 0) {
    store.topics[topicId] = [...existing, ...added];
    saveStore(store);
  }
  return added;
}

// 貼り付けた画像。URL 由来のリンクと違って実体が 1 件ずつ別ファイルなので、重複判定はしない。
export function addImageBookmark(topicId: string, url: string, title: string): void {
  const store = loadStore();
  store.topics[topicId] = [...(store.topics[topicId] ?? []), { url, title, kind: "image" }];
  saveStore(store);
}

// 消した Bookmark を返す。画像が抱えている実体ファイルの後始末は呼び出し側が行う。
export function removeBookmark(topicId: string, url: string): Bookmark | null {
  const store = loadStore();
  const existing = store.topics[topicId];
  const removed = existing?.find((bookmark) => bookmark.url === url);
  if (!existing || !removed) {
    return null;
  }
  const bookmarks = existing.filter((bookmark) => bookmark.url !== url);
  if (bookmarks.length > 0) {
    store.topics[topicId] = bookmarks;
  } else {
    delete store.topics[topicId];
  }
  saveStore(store);
  return removed;
}

export function updateBookmarkTitle(topicId: string, url: string, title: string): boolean {
  const store = loadStore();
  const bookmark = store.topics[topicId]?.find((entry) => entry.url === url);
  if (!bookmark || bookmark.title === title) {
    return false;
  }
  bookmark.title = title;
  saveStore(store);
  return true;
}

// topic のブックマークを全部消し、消したものを返す。
export function removeBookmarks(topicId: string): Bookmark[] {
  const store = loadStore();
  const removed = store.topics[topicId];
  if (!removed) {
    return [];
  }
  delete store.topics[topicId];
  saveStore(store);
  return removed;
}
