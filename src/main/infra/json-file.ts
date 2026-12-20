import fs from "fs";
import path from "path";
import { isErrnoException } from "./errno.js";

// JSON ファイルを読む。ファイルが無ければ null。中身が JSON でなければ例外。
export function readJsonFile(filePath: string): unknown {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch (error) {
    if (isErrnoException(error) && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  return JSON.parse(text);
}

// JSON ファイルを書く。直接書くと、書いている最中のファイルを読んだ側が途中までの JSON を
// 受け取る (Yuru は同時に複数起動できる)。同じディレクトリに書いてから rename すると、読み手には
// 差し替え前か後のどちらかしか見えない。
export function writeJsonFile(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const writingPath = `${filePath}.${process.pid}.writing`;
  fs.writeFileSync(writingPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(writingPath, filePath);
}
