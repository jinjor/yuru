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

export interface PdfPreviewGrant {
  id: string;
  url: string;
}

// PDF を表示できるか。too-large は大きさの上限を超えたことを表し、上限の値を添える。
export type PdfPreviewOutcome =
  | { kind: "ready"; grant: PdfPreviewGrant }
  | { kind: "too-large"; maxBytes: number }
  | { kind: "unavailable" };
