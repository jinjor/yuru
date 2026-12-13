import Type from "typebox";
import { Url, WorktreeId } from "./arg-names.js";
import type { GitHubItem } from "./github.js";

export type BookmarkError =
  | { kind: "invalid-url"; url: string }
  | { kind: "unsupported-image"; supportedFormats: string[] }
  | { kind: "empty-title" }
  | { kind: "github-title-managed"; url: string }
  | { kind: "worktree-unavailable" };

// worktree に紐づく外部リンクのブックマーク。会話の user / assistant message に出た URL を記録する。
// title は解決できるまで URL 文字列が仮 title として入る。
export interface Bookmark {
  url: string;
  title: string;
  // 貼り付けた画像のブックマーク。省略はリンク。画像の url は保存先の file:// URL で、
  // リンクと同じく一覧の識別子 (重複判定・削除・リネームのキー) になる。
  kind?: "image";
  // 画像の実体ファイルの絶対パス。url から導出できるので永続化はせず、main で組み立てる。
  // プレビューは worktree 外の絶対パスを開けるので、これをそのまま渡せば画像が出る。
  imagePath?: string;
  // GitHub の Issue / PR のときだけ載る現在の状態。GitHub から導出できる揮発値なので
  // 永続化はせず、main のポーリングが持つキャッシュから毎回組み立てる。
  status?: GitHubItem;
  // GitHub の Issue / PR は title も GitHub が正で、ポーリングのたびに追従する
  // (applyGitHubStatusChanges 参照)。手動リネームすると即座に上書きされて
  // 意味がなくなるため、そのときだけ false。URL から機械的に決まる値なので、
  // status と同じく永続化せず main 側で組み立てて渡す。
  renamable?: boolean;
}

export const bookmarksContract = {
  invokes: {
    "bookmarks:add": {
      args: Type.Tuple([WorktreeId, Url]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<BookmarkError>({}),
    },
    // クリップボードから貼り付けた画像。dataUrl は FileReader が作る data:image/…;base64,… 形式。
    "bookmarks:addImage": {
      args: Type.Tuple([WorktreeId, Type.String() /* dataUrl */]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<BookmarkError>({}),
    },
    "bookmarks:remove": {
      args: Type.Tuple([WorktreeId, Url]),
      result: Type.Unsafe<void>({}),
    },
    "bookmarks:rename": {
      args: Type.Tuple([WorktreeId, Url, Type.String() /* title */]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<BookmarkError>({}),
    },
  },
  topics: {
    // worktree のブックマーク。
    bookmarks: {
      params: Type.Tuple([WorktreeId]),
      value: Type.Unsafe<Bookmark[]>({}),
    },
  },
};
