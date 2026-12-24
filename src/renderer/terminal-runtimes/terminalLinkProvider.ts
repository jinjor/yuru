import type { IBuffer, ILink } from "@xterm/xterm";
import { findTerminalLinksInBufferLine } from "./terminalBufferLinks";
import type { ExtraTerminalLinkFinder } from "./terminalLinks";

// クリックした場所 (viewport の座標)。
export interface TerminalLinkPosition {
  x: number;
  y: number;
}

export interface TerminalLinkHandlers {
  onUrlActivate: (url: string) => void;
  onPathLinkActivate: (
    path: string,
    line: number | undefined,
    position: TerminalLinkPosition,
  ) => void;
  findExtraLinks?: ExtraTerminalLinkFinder;
}

export function provideTerminalLinks(
  buffer: IBuffer,
  cols: number,
  bufferLineNumber: number,
  { onUrlActivate, onPathLinkActivate, findExtraLinks }: TerminalLinkHandlers,
): ILink[] | undefined {
  const matches = findTerminalLinksInBufferLine(buffer, cols, bufferLineNumber, findExtraLinks);
  if (matches.length === 0) {
    return undefined;
  }

  return matches.map((entry): ILink => ({
    range: entry.range,
    text: entry.text,
    decorations: { pointerCursor: true, underline: true },
    activate(event: MouseEvent): void {
      if (entry.kind === "url") {
        onUrlActivate(entry.url);
        return;
      }
      onPathLinkActivate(entry.path, entry.line, {
        x: event.clientX,
        y: event.clientY,
      });
    },
  }));
}
