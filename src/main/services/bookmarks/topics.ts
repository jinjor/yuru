import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Bookmarks } from "./bookmarks.js";

export function bookmarkTopics(bookmarks: Bookmarks): {
  bookmarks: TopicSource<TopicTypes["bookmarks"]>;
} {
  return {
    bookmarks: { load: (worktreeId) => bookmarks.listWorktreeBookmarks(worktreeId) },
  };
}
