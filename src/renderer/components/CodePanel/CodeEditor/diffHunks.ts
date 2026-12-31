import { diffArrays } from "diff";
import type { GitLineStat } from "../../../../shared/changes";

export interface DiffHunk {
  line: number;
  addedCount: number;
  removedCount: number;
  atEnd: boolean;
}

interface DiffHunks {
  hunks: DiffHunk[];
  stat: GitLineStat;
}

export function computeDiffHunks(originalLines: string[], currentLines: string[]): DiffHunks {
  const changes = diffArrays(originalLines, currentLines);
  const hunks: DiffHunk[] = [];
  let added = 0;
  let deleted = 0;
  let currentLineNumber = 1;
  let i = 0;

  while (i < changes.length) {
    if (!changes[i].added && !changes[i].removed) {
      currentLineNumber += changes[i].count ?? 0;
      i++;
      continue;
    }

    const startLine = currentLineNumber;
    let addedCount = 0;
    let removedCount = 0;
    while (i < changes.length && (changes[i].added === true || changes[i].removed === true)) {
      const count = changes[i].count ?? 0;
      if (changes[i].added) {
        addedCount += count;
        currentLineNumber += count;
      } else {
        removedCount += count;
      }
      i++;
    }

    added += addedCount;
    deleted += removedCount;
    const atEnd = startLine > currentLines.length;
    hunks.push({ line: atEnd ? currentLines.length : startLine, addedCount, removedCount, atEnd });
  }

  return { hunks, stat: { added, deleted } };
}
