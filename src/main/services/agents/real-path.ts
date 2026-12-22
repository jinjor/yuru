import fs from "fs";
import path from "path";

// 作業ディレクトリを realpath 解決してから記録する provider がある（macOS で /tmp が
// /private/tmp になる等）一方、Yuru の worktree パスは未解決の場合があるため、
// cwd を比較するときは両辺を正規化する。
export function normalizeRealPath(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return path.resolve(filePath);
  }
}
