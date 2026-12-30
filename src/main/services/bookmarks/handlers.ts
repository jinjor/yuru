import type { IpcHandler } from "../../../shared/ipc.js";
import type { Bookmarks } from "./bookmarks.js";

type BookmarkIpcName =
  | "bookmarks:add"
  | "bookmarks:addImage"
  | "bookmarks:remove"
  | "bookmarks:rename";

export function createBookmarkHandlers(bookmarks: Bookmarks): {
  [K in BookmarkIpcName]: IpcHandler<K>;
} {
  return {
    "bookmarks:add": (topicId, url) => bookmarks.addBookmark(topicId, url),
    "bookmarks:addImage": (topicId, dataUrl) => bookmarks.addImage(topicId, dataUrl),
    "bookmarks:remove": (topicId, url) => {
      bookmarks.removeBookmark(topicId, url);
    },
    "bookmarks:rename": (topicId, url, title) => bookmarks.renameBookmark(topicId, url, title),
  };
}
