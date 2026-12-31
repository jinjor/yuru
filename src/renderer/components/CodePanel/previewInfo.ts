type PreviewKind = "markdown" | "html" | "svg" | "image" | "audio" | "video" | "pdf";

export interface PreviewInfo {
  kind: PreviewKind | null;
  isBinary: boolean;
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
  const extension = dotIndex > 0 ? fileName.slice(dotIndex + 1).toLowerCase() : "";
  if (!Object.hasOwn(kindByExtension, extension)) {
    return { kind: null, isBinary: false, supportsDiff: false };
  }
  const kind = kindByExtension[extension];
  return { kind, ...capabilitiesByKind[kind] };
}
