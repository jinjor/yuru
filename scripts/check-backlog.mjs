// docs/backlog.md の表に、同じ ID の項目が 2 つ以上ないか確かめる。
// 別々のブランチで同じ番号を取ると、マージしてもコンフリクトせずに重複が残るため。
import { readFileSync } from "node:fs";

const BACKLOG_PATH = "docs/backlog.md";

const linesById = new Map();
for (const [index, line] of readFileSync(BACKLOG_PATH, "utf8").split("\n").entries()) {
  const id = /^\|\s*([A-Z]\d+)\s*\|/.exec(line)?.[1];
  if (id !== undefined) {
    linesById.set(id, [...(linesById.get(id) ?? []), index + 1]);
  }
}

if (linesById.size === 0) {
  console.error(`${BACKLOG_PATH}: ID のある項目が見つからない`);
  process.exit(1);
}

const duplicates = [...linesById].filter(([, lines]) => lines.length > 1);
for (const [id, lines] of duplicates) {
  console.error(`${BACKLOG_PATH}: ${id} が重複している (${lines.join(", ")} 行目)`);
}
if (duplicates.length > 0) {
  process.exit(1);
}
