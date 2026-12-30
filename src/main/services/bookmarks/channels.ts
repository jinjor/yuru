import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Bookmarks } from "./bookmarks.js";

export function createBookmarkChannels(bookmarks: Bookmarks): {
  bookmarks: ChannelSource<ChannelTypes["bookmarks"]>;
} {
  return {
    bookmarks: { load: (topicId) => bookmarks.listTopicBookmarks(topicId) },
  };
}
