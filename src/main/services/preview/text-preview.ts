import type { GitDiffDocument } from "../../../shared/preview.js";
import { isBinaryContent } from "../../infra/binary-content.js";
import { readRegularFile } from "../../infra/fs.js";
import type { DiffBuffers } from "../changes/index.js";

// 不在 (null) と空ファイル ("") を区別する: 削除は null、空ファイルは ""。
// バイナリの存在する側は "" にする (バイト列を文字列で送らない)。
function bufferToContent(buffer: Buffer | null, isBinary: boolean): string | null {
  if (buffer === null) {
    return null;
  }
  return isBinary ? "" : buffer.toString("utf-8");
}

export function buildGitDiffDocument(filePath: string, buffers: DiffBuffers): GitDiffDocument {
  const { originalBuffer, currentBuffer } = buffers;
  const isBinary = [originalBuffer, currentBuffer].some(
    (buffer) => buffer !== null && isBinaryContent(buffer),
  );
  const size = Math.max(originalBuffer?.byteLength ?? 0, currentBuffer?.byteLength ?? 0);

  return {
    path: filePath,
    originalContent: bufferToContent(originalBuffer, isBinary),
    currentContent: bufferToContent(currentBuffer, isBinary),
    isBinary,
    size,
  };
}

// worktree 外のファイル用。git は関わらず、差分なし (original = current) のドキュメント
// として返す。不在・通常ファイルでない場合は null。
export async function getFileDocument(absolutePath: string): Promise<GitDiffDocument | null> {
  const buffer = await readRegularFile(absolutePath);
  if (buffer === null) {
    return null;
  }
  const isBinary = isBinaryContent(buffer);
  const content = bufferToContent(buffer, isBinary);
  return {
    path: absolutePath,
    originalContent: content,
    currentContent: content,
    isBinary,
    size: buffer.byteLength,
  };
}
