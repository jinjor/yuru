// 読み込んだデータがバイナリかどうかの簡易判定。
export function isBinaryContent(content: Uint8Array): boolean {
  return content.includes(0);
}
