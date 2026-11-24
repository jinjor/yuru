import type { InvokeHandler } from "../../../shared/ipc.js";
import type { Bookmarks } from "./bookmarks.js";

type BookmarkChannel =
  | "bookmarks:add"
  | "bookmarks:addImage"
  | "bookmarks:remove"
  | "bookmarks:rename";

export function bookmarkHandlers(bookmarks: Bookmarks): {
  [K in BookmarkChannel]: InvokeHandler<K>;
} {
  return {
    "bookmarks:add": (worktreeId, url) => bookmarks.add(worktreeId, url),
    "bookmarks:addImage": (worktreeId, dataUrl) => bookmarks.addImage(worktreeId, dataUrl),
    "bookmarks:remove": (worktreeId, url) => bookmarks.remove(worktreeId, url),
    "bookmarks:rename": (worktreeId, url, title) => bookmarks.rename(worktreeId, url, title),
  };
}
