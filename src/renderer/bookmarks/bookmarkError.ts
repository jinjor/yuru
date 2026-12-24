import type { BookmarkError } from "../../shared/bookmarks";
import type { UnexpectedError } from "../../shared/result";

// ブックマーク操作のエラーを、画面へそのまま出せる文言と補足へ変換する。
export function formatBookmarkError(error: BookmarkError | UnexpectedError): {
  message: string;
  detail?: string;
} {
  switch (error.kind) {
    case "invalid-url":
      return {
        message: "Only http/https/chrome URLs and absolute file paths can be bookmarked.",
        detail: error.url,
      };
    case "unsupported-image":
      return { message: `Only ${error.supportedFormats.join(", ")} images can be bookmarked.` };
    case "empty-title":
      return { message: "Bookmark title can't be empty." };
    case "github-title-managed":
      return {
        message: "GitHub bookmarks follow the GitHub title and can't be renamed.",
        detail: error.url,
      };
    case "topic-unavailable":
      return { message: "This topic is no longer available." };
    case "unexpected":
      return { message: error.message, detail: error.detail };
  }
}
