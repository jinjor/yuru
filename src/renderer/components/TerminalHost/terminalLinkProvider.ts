import type { IBuffer, ILink } from "@xterm/xterm";
import { findGitHubIssueOrPrLinks } from "./githubLinks";
import { findTerminalLinksInBufferLine } from "./terminalBufferLinks";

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
  githubRepoSlug: string | null;
}

export function provideTerminalLinks(
  buffer: IBuffer,
  cols: number,
  bufferLineNumber: number,
  { onUrlActivate, onPathLinkActivate, githubRepoSlug }: TerminalLinkHandlers,
): ILink[] | undefined {
  const matches = findTerminalLinksInBufferLine(buffer, cols, bufferLineNumber, (lineText) =>
    findGitHubIssueOrPrLinks(lineText, githubRepoSlug),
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
