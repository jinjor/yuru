import styles from "./fileDrag.module.css";

const PASTE_PATH_DRAG_TYPE = "application/x-yuru-paste-path";

export function beginPastePathDrag(
  dataTransfer: DataTransfer,
  source: HTMLElement,
  path: string,
): void {
  dataTransfer.effectAllowed = "copy";
  dataTransfer.setData(PASTE_PATH_DRAG_TYPE, path);
  source.classList.add(styles.fileTransferDragging);
}

export function setFileDownloadDrag(
  dataTransfer: DataTransfer,
  absolutePath: string,
  fileName: string,
): void {
  if (fileName.includes(":")) {
    return;
  }
  dataTransfer.setData(
    "DownloadURL",
    `application/octet-stream:${fileName}:${buildFileUrl(absolutePath)}`,
  );
}

function buildFileUrl(absolutePath: string): string {
  return `file://${absolutePath.split("/").map(encodeURIComponent).join("/")}`;
}

export function endPastePathDrag(source: HTMLElement): void {
  source.classList.remove(styles.fileTransferDragging);
}

export function hasPastePathDrag(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes(PASTE_PATH_DRAG_TYPE);
}

export function readPastePathDrag(dataTransfer: DataTransfer): string {
  return dataTransfer.getData(PASTE_PATH_DRAG_TYPE);
}
