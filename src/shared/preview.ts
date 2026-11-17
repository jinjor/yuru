export const MAX_PDF_PREVIEW_BYTES = 50 * 1024 * 1024;

export type PreviewKind = "markdown" | "html" | "image" | "audio" | "video" | "pdf";

interface PreviewInfo {
  kind: PreviewKind | null;
  isBinary: boolean;
}

// 拡張子から選ぶ表示方式。実際に表示できるかは各表示先が読み込み時に判断する。
const previewsByExtension: Readonly<Record<string, PreviewInfo>> = {
  md: { kind: "markdown", isBinary: false },
  markdown: { kind: "markdown", isBinary: false },
  htm: { kind: "html", isBinary: false },
  html: { kind: "html", isBinary: false },
  apng: { kind: "image", isBinary: true },
  avif: { kind: "image", isBinary: true },
  bmp: { kind: "image", isBinary: true },
  gif: { kind: "image", isBinary: true },
  ico: { kind: "image", isBinary: true },
  jpeg: { kind: "image", isBinary: true },
  jpg: { kind: "image", isBinary: true },
  png: { kind: "image", isBinary: true },
  svg: { kind: "image", isBinary: false },
  webp: { kind: "image", isBinary: true },
  aac: { kind: "audio", isBinary: true },
  flac: { kind: "audio", isBinary: true },
  m4a: { kind: "audio", isBinary: true },
  mp3: { kind: "audio", isBinary: true },
  oga: { kind: "audio", isBinary: true },
  ogg: { kind: "audio", isBinary: true },
  opus: { kind: "audio", isBinary: true },
  wav: { kind: "audio", isBinary: true },
  weba: { kind: "audio", isBinary: true },
  // .mov は Chromium で再生できるとは限らないが、動画の表示先でエラーを示す。
  m4v: { kind: "video", isBinary: true },
  mov: { kind: "video", isBinary: true },
  mp4: { kind: "video", isBinary: true },
  ogv: { kind: "video", isBinary: true },
  webm: { kind: "video", isBinary: true },
  pdf: { kind: "pdf", isBinary: true },
};

export function getPreviewInfo(filePath: string): PreviewInfo {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const dotIndex = fileName.lastIndexOf(".");
  // 拡張子のないファイルと .png のような dotfile はテキストの表示先に渡す。
  const extension = dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : "";
  // 未知の形式はテキスト側で中身を確認する。
  return Object.hasOwn(previewsByExtension, extension)
    ? previewsByExtension[extension]
    : { kind: null, isBinary: false };
}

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
