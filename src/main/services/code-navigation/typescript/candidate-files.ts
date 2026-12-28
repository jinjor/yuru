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
  return await listMatchingFiles(worktreePath, [
    "--fixed-strings",
    "--word-regexp",
    ...names.map((name) => `--regexp=${name}`),
  ]);
}

// specifiers のどれかを、パスの最後の名前か全体とする文字列を含む TypeScript のファイル。default
// export は、取り込む側が付けた名前では探せないので、取り込み元の書き方から探す。
export async function findFilesImportingModules(
  worktreePath: string,
  specifiers: readonly string[],
): Promise<string[]> {
  if (specifiers.length === 0) {
    return [];
  }
  const alternatives = specifiers.map(escapeRegExp).join("|");
  return await listMatchingFiles(worktreePath, [
    `--regexp=["'](?:[^"']*/)?(?:${alternatives})(?:\\.[cm]?[jt]sx?)?["']`,
  ]);
}

// .gitignore で除かれていない package.json。
export async function listPackageJsonFiles(worktreePath: string): Promise<string[]> {
  return await runRipgrep(worktreePath, ["--files", "--glob=package.json"]);
}

async function listMatchingFiles(worktreePath: string, patternArgs: string[]): Promise<string[]> {
  return await runRipgrep(worktreePath, [
    "--files-with-matches",
    "--case-sensitive",
    `--glob=${TYPESCRIPT_GLOB}`,
    ...patternArgs,
  ]);
}

// 結果の順は実行のたびに変わりうるので、並べ直して返す。
async function runRipgrep(worktreePath: string, args: string[]): Promise<string[]> {
  let output: string;
  try {
    output = await exec(
      await getRipgrepPath(),
      ["--no-config", "--null", ...args, "."],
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

function escapeRegExp(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&");
}
