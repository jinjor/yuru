import Type from "typebox";
import { TopicId, Url } from "./arg-names.js";
import type { GitHubItem } from "./github.js";

export type BookmarkError =
  | { kind: "invalid-url"; url: string }
  | { kind: "unsupported-image"; supportedFormats: string[] }
  | { kind: "empty-title" }
  | { kind: "github-title-managed"; url: string }
  | { kind: "topic-unavailable" };

export interface Bookmark {
  url: string;
  title: string;
  kind?: "image" | "file";
  imagePath?: string;
  status?: GitHubItem;
  renamable?: boolean;
}

const DataUrl = Type.String();
const BookmarkTitle = Type.String();

export const bookmarksContract = {
  invokes: {
    "bookmarks:add": {
      args: Type.Tuple([TopicId, Url]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<BookmarkError>({}),
    },
    "bookmarks:addImage": {
      args: Type.Tuple([TopicId, DataUrl]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<BookmarkError>({}),
    },
    "bookmarks:remove": {
      args: Type.Tuple([TopicId, Url]),
      result: Type.Unsafe<void>({}),
    },
    "bookmarks:rename": {
      args: Type.Tuple([TopicId, Url, BookmarkTitle]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<BookmarkError>({}),
    },
  },
  channels: {
    bookmarks: {
      params: Type.Tuple([TopicId]),
      value: Type.Unsafe<Bookmark[]>({}),
    },
  },
};
