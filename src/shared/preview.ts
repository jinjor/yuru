import Type from "typebox";
import { FilePath, Oid, Url, WorktreeId } from "./arg-names.js";
import { GitDiffScope } from "./changes.js";
import type { PullRequestSummary } from "./github.js";

export interface GitDiffDocument {
  path: string;
  // null は元側にファイルが無いこと (例: 新規追加されたファイル)。
  originalContent: string | null;
  // null は作業ツリーにファイルが無いこと (例: 削除されたファイル)。"" は空ファイル。
  currentContent: string | null;
  isBinary: boolean;
  size: number;
}

export interface GitBlameCommit {
  oid: string;
  author: string;
  // epoch ms
  authorTime: number;
  summary: string;
  // shallow clone で履歴が切れている commit。ここに割り当てられた行が本当はどこで入ったかは、
  // この clone からは分からない (境界より古い行がすべてこの commit のものとして出る)。
  historyTruncated: boolean;
}

// 差分の表示側 (右側) の内容に対する blame。
export interface GitBlame {
  // 表示側の行ごとに、その行を入れた commit (commits の添字)。null は未コミットの行。
  // 行番号 - 1 で引く。
  lines: (number | null)[];
  commits: GitBlameCommit[];
}

// 画像・音声・動画は中身を文字列にできないので、テキストの GitDiffDocument とは別に取得する。
// 中身は含めず、読み取り元の実パス・大きさ・版の識別子だけを渡す。
export interface PreviewSide {
  absolutePath: string;
  byteLength: number;
  contentId: string;
}

export interface PreviewDiffDocument {
  path: string;
  // null は元側にファイルが無いこと (例: 新規追加された画像)。
  original: PreviewSide | null;
  // null は現在側にファイルが無いこと (例: 削除された画像)。
  current: PreviewSide | null;
}

export interface HtmlPreviewGrant {
  id: string;
  url: string;
}

interface PdfPreviewGrant {
  id: string;
  url: string;
}

// PDF を表示できるか。too-large は大きさの上限を超えたことを表し、上限の値を添える。
export type PdfPreviewOutcome =
  | { kind: "ready"; grant: PdfPreviewGrant }
  | { kind: "too-large"; maxBytes: number }
  | { kind: "unavailable" };

// プレビューの購読の scope。null は HEAD ↔ 作業ツリーの合算。
const NullableScope = Type.Union([GitDiffScope, Type.Null()]);
const OptionalScope = Type.Optional(Type.Union([GitDiffScope, Type.Undefined()]));

export const previewContract = {
  invokes: {
    "preview:readDiffDocument": {
      args: Type.Tuple([WorktreeId, FilePath, OptionalScope], { minItems: 2 }),
      result: Type.Unsafe<GitDiffDocument | null>({}),
    },
    "preview:commitMessage": {
      args: Type.Tuple([WorktreeId, Oid]),
      result: Type.Unsafe<string | null>({}),
    },
    // blame のカードに出す、その commit に紐づく PR。GitHub に問い合わせられないとき (gh が
    // 無い・未認証・GitHub の repository でない・通信失敗) は null。
    "preview:findPullRequestsContainingCommit": {
      args: Type.Tuple([WorktreeId, Oid]),
      result: Type.Unsafe<PullRequestSummary[] | null>({}),
    },
  },
  sends: {
    // HTML プレビューの iframe から、利用者が押したリンクを外部で開くよう頼む。
    "preview:openExternal": {
      args: Type.Tuple([Url]),
    },
  },
  topics: {
    // テキストの差分のプレビュー。params は worktree、ファイル、scope。scope は Changes
    // pane から選んだときだけ入り、null は HEAD ↔ 作業ツリーの合算。
    "preview:diffDocument": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<GitDiffDocument | null>({}),
    },
    // 差分の表示側の内容に対する blame。params はテキストの差分と同じ。worktree 外のファイルや、
    // 表示側にファイルが無いときは null。
    "preview:blame": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<GitBlame | null>({}),
    },
    // 画像・音声・動画のプレビュー。params はテキストの差分と同じ。開けない path は null。
    // 中身は含まない。
    "preview:mediaDocument": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<PreviewDiffDocument | null>({}),
    },
    // HTML プレビューの配信許可。購読している間だけ有効で、購読終了時に自動解放する。
    "preview:html": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<HtmlPreviewGrant | null>({}),
    },
    // PDF プレビューの配信許可。購読している間だけ有効で、購読終了時に自動解放する。
    "preview:pdf": {
      params: Type.Tuple([WorktreeId, FilePath, NullableScope]),
      value: Type.Unsafe<PdfPreviewOutcome>({}),
    },
  },
};
