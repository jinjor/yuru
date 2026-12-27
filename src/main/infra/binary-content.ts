export function isBinaryContent(content: Uint8Array): boolean {
  return content.includes(0);
}
