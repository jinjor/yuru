import path from "path";
import { exec, isExitCode } from "../../../infra/exec.js";
import { getRipgrepPath } from "../../../infra/ripgrep.js";

const TYPESCRIPT_GLOB = "*.{ts,tsx,mts,cts}";

// .gitignore で除かれていない TypeScript のファイルのうち、names のどれかを単語として含むもの。
export async function findFilesContainingNames(
  worktreePath: string,
  names: readonly string[],
): Promise<string[]> {
  if (names.length === 0) {
    return [];
  }
  let output: string;
  try {
    output = await exec(
      await getRipgrepPath(),
      [
        "--no-config",
        "--null",
        "--files-with-matches",
        "--case-sensitive",
        `--glob=${TYPESCRIPT_GLOB}`,
        "--fixed-strings",
        "--word-regexp",
        ...names.map((name) => `--regexp=${name}`),
        ".",
      ],
      worktreePath,
    );
  } catch (error) {
    // 1 件も無いときの終了コード。
    if (isExitCode(error, 1)) {
      return [];
    }
    throw error;
  }
  return output
    .split("\0")
    .filter((relativePath) => relativePath.length > 0)
    .map((relativePath) => path.resolve(worktreePath, relativePath))
    .sort();
}
