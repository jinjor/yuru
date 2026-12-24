import type { IBuffer, ILink } from "@xterm/xterm";
import { findTerminalLinksInBufferLine } from "./terminalBufferLinks";

// クリックした場所 (viewport の座標)。行き先を選ばせる浮き窓をそこに出す。
export interface PathLinkPosition {
  x: number;
  y: number;
}

interface TerminalLinkHandlers {
  currentGitHubRepoSlug: string | null;
  onUrlActivate: (url: string) => void;
  onPathLinkActivate: (
    targetPath: string,
    line: number | undefined,
    position: PathLinkPosition,
  ) => void;
}

export function provideTerminalLinks(
  buffer: IBuffer,
  cols: number,
  bufferLineNumber: number,
  { currentGitHubRepoSlug, onUrlActivate, onPathLinkActivate }: TerminalLinkHandlers,
): ILink[] | undefined {
  const matches = findTerminalLinksInBufferLine(
    buffer,
    cols,
    bufferLineNumber,
    currentGitHubRepoSlug,
  );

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
