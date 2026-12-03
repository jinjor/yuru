import Type, { type TSchema } from "typebox";
import { FilePath, Oid, Url, WorktreeId } from "./arg-names.js";
import { GitDiffScope } from "./changes.js";
import type { Result } from "./result.js";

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

const GrantId = Type.String();
// プレビューの購読の scope。null は HEAD ↔ 作業ツリーの合算。
const NullableScope = Type.Union([GitDiffScope, Type.Null()]);
const OptionalScope = Type.Optional(Type.Union([GitDiffScope, Type.Undefined()]));

export interface PreviewInvokes {
  "preview:readDiffDocument": { result: Result<GitDiffDocument | null> };
  // 差分の表示側の内容に対する blame。worktree 外のファイルや、表示側にファイルが無いときは null。
  "preview:blame": { result: Result<GitBlame | null> };
  "preview:commitMessage": { result: Result<string | null> };
  "preview:createHtml": { result: Result<HtmlPreviewGrant> };
  "preview:releaseHtml": { result: void };
  "preview:createPdf": { result: Result<PdfPreviewOutcome> };
  "preview:releasePdf": { result: void };
}

export const previewInvokeArgs = {
  "preview:readDiffDocument": Type.Tuple([WorktreeId, FilePath, OptionalScope], { minItems: 2 }),
  "preview:blame": Type.Tuple([WorktreeId, FilePath, OptionalScope], { minItems: 2 }),
  "preview:commitMessage": Type.Tuple([WorktreeId, Oid]),
  "preview:createHtml": Type.Tuple([WorktreeId, FilePath, Type.String() /* content */]),
  "preview:releaseHtml": Type.Tuple([GrantId]),
  "preview:createPdf": Type.Tuple([WorktreeId, FilePath, OptionalScope], { minItems: 2 }),
  "preview:releasePdf": Type.Tuple([GrantId]),
} satisfies { [K in keyof PreviewInvokes]: TSchema };

export const previewSendArgs = {
  // HTML プレビューの iframe から、利用者が押したリンクを外部で開くよう頼む。
  "preview:openExternal": Type.Tuple([Url]),
};

export interface PreviewTopics {
  // テキストの差分のプレビュー。params は worktree、ファイル、scope、follow。scope は Changes
  // pane から選んだときだけ入り、null は HEAD ↔ 作業ツリーの合算。follow なら、表示している間は
  // 中身の変化を追いかける。
  "preview:diffDocument": { value: Result<GitDiffDocument | null> };
  // 画像・音声・動画・PDF のプレビュー。params はテキストの差分と同じ。開けない path は null。
  // 中身は含まない。
  "preview:mediaDocument": { value: Result<PreviewDiffDocument | null> };
}

export const previewTopicParams = {
  "preview:diffDocument": Type.Tuple([WorktreeId, FilePath, NullableScope, Type.Boolean()]),
  "preview:mediaDocument": Type.Tuple([WorktreeId, FilePath, NullableScope, Type.Boolean()]),
} satisfies { [K in keyof PreviewTopics]: TSchema };
