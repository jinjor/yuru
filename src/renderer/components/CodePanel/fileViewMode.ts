import type { PreviewInfo } from "./previewInfo";

export type FileViewMode = "preview" | "view" | "edit";

export function getDefaultFileViewMode(previewInfo: PreviewInfo, hasDiff: boolean): FileViewMode {
  const hasPreview = previewInfo.kind !== null;
  if (hasDiff) {
    if (hasPreview && previewInfo.supportsDiff) {
      return "preview";
    }
    if (!previewInfo.isBinary) {
      return "view";
    }
  }
  return hasPreview ? "preview" : "view";
}
