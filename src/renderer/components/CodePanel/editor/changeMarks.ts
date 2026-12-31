import type { DiffHunk } from "../diffHunks";

export type ChangeKind = "added" | "deleted" | "deleted-end";

export interface ChangeMark {
  line: number;
  kind: ChangeKind;
}

export function buildChangeMarks(hunks: readonly DiffHunk[]): ChangeMark[] {
  const marks: ChangeMark[] = [];
  for (const hunk of hunks) {
    if (hunk.addedCount > 0) {
      for (let offset = 0; offset < hunk.addedCount; offset++) {
        marks.push({ line: hunk.line + offset, kind: "added" });
      }
      continue;
    }
    marks.push({ line: hunk.line, kind: hunk.atEnd ? "deleted-end" : "deleted" });
  }
  return marks;
}
