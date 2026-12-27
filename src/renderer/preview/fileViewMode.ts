import type { PreviewInfo } from "./previewInfo";

// preview は 描画できる形式で選べるプレビュー。閲覧 (view)・編集 (edit) と排他。
export type FileViewMode = "preview" | "view" | "edit";

// 初期表示のモード。
// 差分ありの優先順位: preview-diff → text-diff → preview → text
// 差分なしの優先順位: preview → text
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
