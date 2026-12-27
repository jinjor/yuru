import Type from "typebox";
import { TopicId, Url } from "./arg-names.js";
import type { GitHubItem } from "./github.js";

export type BookmarkError =
  | { kind: "invalid-url"; url: string }
  | { kind: "unsupported-image"; supportedFormats: string[] }
  | { kind: "empty-title" }
  | { kind: "github-title-managed"; url: string }
  | { kind: "topic-unavailable" };

// topic のブックマーク。ターミナルでクリックした URL、GitHub の Issue / PR、worktree の外の
// ファイル (/tmp/notes.md など) を記録する。title は解決できるまで URL 文字列が仮 title として入る。
export interface Bookmark {
  url: string;
  title: string;
  // image は貼り付けた画像、file は worktree の外のファイル。省略はリンク。画像の url は保存先の
  // file:// URL、ファイルの url は絶対パスで、リンクと同じく一覧の識別子 (重複判定・削除・
  // リネームのキー) になる。
  kind?: "image" | "file";
  // 画像の実体ファイルの絶対パス。url から導出できるので永続化はせず、main で組み立てる。
  // プレビューは worktree 外の絶対パスを開けるので、これをそのまま渡せば画像が出る。
  imagePath?: string;
  // GitHub の Issue / PR のときだけ載る現在の状態。GitHub から導出できる揮発値なので
  // 永続化はせず、main のポーリングが持つキャッシュから毎回組み立てる。
  status?: GitHubItem;
  // GitHub の Issue / PR は title も GitHub が正で、ポーリングのたびに追従する。手動リネーム
  // すると即座に上書きされて意味がなくなるため、そのときだけ false。URL から機械的に決まる値
  // なので、status と同じく永続化せず main 側で組み立てて渡す。
  renamable?: boolean;
}

const DataUrl = Type.String();
const BookmarkTitle = Type.String();

export const bookmarksContract = {
  invokes: {
    // URL か、worktree の外のファイルの絶対パス。
    "bookmarks:add": {
      args: Type.Tuple([TopicId, Url]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<BookmarkError>({}),
    },
    // クリップボードから貼り付けた画像。dataUrl は FileReader が作る data:image/…;base64,… 形式。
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
    // topic のブックマーク。
    bookmarks: {
      params: Type.Tuple([TopicId]),
      value: Type.Unsafe<Bookmark[]>({}),
    },
  },
};
