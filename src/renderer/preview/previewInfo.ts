type PreviewKind = "markdown" | "html" | "svg" | "image" | "audio" | "video" | "pdf";

export interface PreviewInfo {
  kind: PreviewKind | null;
  isBinary: boolean;
  // プレビュー自体が差分表示 (Before / After 等) を持っているか。
  supportsDiff: boolean;
}

const capabilitiesByKind: Readonly<
  Record<PreviewKind, { isBinary: boolean; supportsDiff: boolean }>
> = {
  markdown: { isBinary: false, supportsDiff: false },
  html: { isBinary: false, supportsDiff: false },
  svg: { isBinary: false, supportsDiff: true },
  image: { isBinary: true, supportsDiff: true },
  audio: { isBinary: true, supportsDiff: true },
  video: { isBinary: true, supportsDiff: true },
  pdf: { isBinary: true, supportsDiff: false },
};

// 拡張子から選ぶ表示方式。実際に表示できるかは各表示先が読み込み時に判断する。
const kindByExtension: Readonly<Record<string, PreviewKind>> = {
  md: "markdown",
  markdown: "markdown",
  htm: "html",
  html: "html",
  svg: "svg",
  apng: "image",
  avif: "image",
  bmp: "image",
  gif: "image",
  ico: "image",
  jpeg: "image",
  jpg: "image",
  png: "image",
  webp: "image",
  aac: "audio",
  flac: "audio",
  m4a: "audio",
  mp3: "audio",
  oga: "audio",
  ogg: "audio",
  opus: "audio",
  wav: "audio",
  weba: "audio",
  // .mov は Chromium で再生できるとは限らないが、動画の表示先でエラーを示す。
  m4v: "video",
  mov: "video",
  mp4: "video",
  ogv: "video",
  webm: "video",
  pdf: "pdf",
};

export function getPreviewInfo(filePath: string): PreviewInfo {
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const dotIndex = fileName.lastIndexOf(".");
  // 拡張子のないファイルと .png のような dotfile はテキストの表示先に渡す。
  const extension = dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : "";
  // 未知の形式はテキスト側で中身を確認する。
  if (!Object.hasOwn(kindByExtension, extension)) {
    return { kind: null, isBinary: false, supportsDiff: false };
  }
  const kind = kindByExtension[extension];
  return { kind, ...capabilitiesByKind[kind] };
}
