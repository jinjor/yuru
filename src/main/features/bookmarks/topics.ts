import type { TopicSource } from "../../../shared/ipc.js";
import type { Bookmarks } from "./bookmarks.js";

export function bookmarkTopics(bookmarks: Bookmarks): { bookmarks: TopicSource<"bookmarks"> } {
  return {
    bookmarks: { load: (worktreeId) => bookmarks.list(worktreeId) },
  };
}
