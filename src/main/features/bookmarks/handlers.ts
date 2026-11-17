import type { CommandHandler } from "../../../shared/ipc.js";
import type { Bookmarks } from "./bookmarks.js";

type BookmarkCommand =
  | "bookmarks:list"
  | "bookmarks:add"
  | "bookmarks:addImage"
  | "bookmarks:remove"
  | "bookmarks:rename";

export function bookmarkHandlers(bookmarks: Bookmarks): {
  [K in BookmarkCommand]: CommandHandler<K>;
} {
  return {
    "bookmarks:list": (worktreeId) => bookmarks.list(worktreeId),
    "bookmarks:add": (worktreeId, url) => bookmarks.add(worktreeId, url),
    "bookmarks:addImage": (worktreeId, dataUrl) => bookmarks.addImage(worktreeId, dataUrl),
    "bookmarks:remove": (worktreeId, url) => bookmarks.remove(worktreeId, url),
    "bookmarks:rename": (worktreeId, url, title) => bookmarks.rename(worktreeId, url, title),
  };
}
