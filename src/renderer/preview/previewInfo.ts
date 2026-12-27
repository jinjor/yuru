type PreviewKind = "markdown" | "html" | "image" | "audio" | "video" | "pdf";

export interface PreviewInfo {
  kind: PreviewKind | null;
  isBinary: boolean;
  // プレビュー自体が差分表示 (Before / After 等) を持っているか。
  supportsDiff: boolean;
}

// 拡張子から選ぶ表示方式。実際に表示できるかは各表示先が読み込み時に判断する。
const previewsByExtension: Readonly<Record<string, PreviewInfo>> = {
  md: { kind: "markdown", isBinary: false, supportsDiff: false },
  markdown: { kind: "markdown", isBinary: false, supportsDiff: false },
  htm: { kind: "html", isBinary: false, supportsDiff: false },
  html: { kind: "html", isBinary: false, supportsDiff: false },
  apng: { kind: "image", isBinary: true, supportsDiff: true },
  avif: { kind: "image", isBinary: true, supportsDiff: true },
  bmp: { kind: "image", isBinary: true, supportsDiff: true },
  gif: { kind: "image", isBinary: true, supportsDiff: true },
  ico: { kind: "image", isBinary: true, supportsDiff: true },
  jpeg: { kind: "image", isBinary: true, supportsDiff: true },
  jpg: { kind: "image", isBinary: true, supportsDiff: true },
  png: { kind: "image", isBinary: true, supportsDiff: true },
  svg: { kind: "image", isBinary: false, supportsDiff: true },
  webp: { kind: "image", isBinary: true, supportsDiff: true },
  aac: { kind: "audio", isBinary: true, supportsDiff: true },
  flac: { kind: "audio", isBinary: true, supportsDiff: true },
  m4a: { kind: "audio", isBinary: true, supportsDiff: true },
  mp3: { kind: "audio", isBinary: true, supportsDiff: true },
  oga: { kind: "audio", isBinary: true, supportsDiff: true },
  ogg: { kind: "audio", isBinary: true, supportsDiff: true },
  opus: { kind: "audio", isBinary: true, supportsDiff: true },
  wav: { kind: "audio", isBinary: true, supportsDiff: true },
  weba: { kind: "audio", isBinary: true, supportsDiff: true },
  // .mov は Chromium で再生できるとは限らないが、動画の表示先でエラーを示す。
  m4v: { kind: "video", isBinary: true, supportsDiff: true },
  mov: { kind: "video", isBinary: true, supportsDiff: true },
  mp4: { kind: "video", isBinary: true, supportsDiff: true },
  ogv: { kind: "video", isBinary: true, supportsDiff: true },
  webm: { kind: "video", isBinary: true, supportsDiff: true },
  pdf: { kind: "pdf", isBinary: true, supportsDiff: false },
};

export function getPreviewInfo(filePath: string): PreviewInfo {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const dotIndex = fileName.lastIndexOf(".");
  // 拡張子のないファイルと .png のような dotfile はテキストの表示先に渡す。
  const extension = dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : "";
  // 未知の形式はテキスト側で中身を確認する。
  return Object.hasOwn(previewsByExtension, extension)
    ? previewsByExtension[extension]
    : { kind: null, isBinary: false, supportsDiff: false };
}
