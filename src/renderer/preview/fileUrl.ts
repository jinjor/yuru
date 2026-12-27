import type { PreviewSide } from "../../shared/preview";

export function previewFileUrl({ absolutePath, contentId }: PreviewSide): string {
  const path = /^[a-z]:[\\/]|^\\\\/i.test(absolutePath)
    ? absolutePath.replaceAll("\\", "/")
    : absolutePath;
  const encoded = encodeURI(path).replaceAll("#", "%23").replaceAll("?", "%3F");
  return `${new URL(`file:${encoded}`).href}?v=${encodeURIComponent(contentId)}`;
}
