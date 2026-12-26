import path from "path";
import { exec, isExitCode } from "../exec.js";
import { statExisting } from "../fs.js";

interface GitRefInfo {
  sha: string;
  symref: string | null;
}

// 指定した完全名 ref の SHA とシンボリック参照先をまとめて読む。存在しない ref や
// リンク先が欠けた symref は結果に含まれない。
export async function readGitRefs(
  cwd: string,
  refNames: readonly string[],
): Promise<Map<string, GitRefInfo>> {
  if (refNames.length === 0) {
    return new Map();
  }
  const wanted = new Set(refNames);
  const output = await exec(
    "git",
    ["for-each-ref", "--format=%(refname)%00%(symref)%00%(objectname)", ...refNames],
    cwd,
  );
  const refs = new Map<string, GitRefInfo>();
  for (const line of output.split("\n")) {
    if (!line) {
      continue;
    }
    const [refName, symref, sha] = line.split("\0");
    if (!refName || !sha || !wanted.has(refName)) {
      continue;
    }
    refs.set(refName, { sha, symref: symref || null });
  }
  return refs;
}

export async function isAncestor(
  cwd: string,
  ancestorRef: string,
  descendantRef: string,
): Promise<boolean> {
  try {
    await exec("git", ["merge-base", "--is-ancestor", ancestorRef, descendantRef], cwd);
    return true;
  } catch (error) {
    if (isExitCode(error, 1)) {
      return false;
    }
    throw error;
  }
}

export async function countCommitsBetween(
  cwd: string,
  fromRef: string,
  toRef: string,
): Promise<number> {
  const output = await exec("git", ["rev-list", "--count", `${fromRef}..${toRef}`], cwd);
  const count = Number.parseInt(output.trim(), 10);
  if (!Number.isFinite(count)) {
    throw new Error(`Unexpected git rev-list --count output: ${JSON.stringify(output)}`);
  }
  return count;
}

export async function getMergeBase(
  cwd: string,
  leftRef: string,
  rightRef: string,
): Promise<string | null> {
  try {
    const output = await exec("git", ["merge-base", leftRef, rightRef], cwd);
    return output.trim() || null;
  } catch (error) {
    // 履歴が繋がらない branch 同士では merge-base が 1 で終わる
    if (isExitCode(error, 1)) {
      return null;
    }
    throw error;
  }
}

export async function getCurrentBranch(cwd: string): Promise<string | null> {
  try {
    const output = await exec("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
    const branch = output.trim();
    return branch || null;
  } catch {
    return null;
  }
}

export async function getHeadSha(cwd: string): Promise<string | null> {
  try {
    const output = await exec("git", ["rev-parse", "HEAD"], cwd);
    return output.trim() || null;
  } catch {
    return null;
  }
}

export async function getHeadCommittedAt(cwd: string): Promise<number | null> {
  try {
    const output = await exec("git", ["show", "-s", "--format=%ct", "HEAD"], cwd);
    return Number(output.trim()) * 1000;
  } catch {
    return null;
  }
}

export async function getRepoRootForProject(cwd: string): Promise<string | null> {
  try {
    const commonDir = await exec("git", ["rev-parse", "--git-common-dir"], cwd);
    const resolvedCommonDir = path.resolve(cwd, commonDir.trim());
    return path.dirname(resolvedCommonDir);
  } catch {
    return null;
  }
}

// directoryPath の直下に .git があるか (linked worktree は .git ファイル、main worktree は .git
// ディレクトリ)。git は呼ばないので、.git が正しい repo を指しているかまでは確かめない。
export async function hasDotGit(directoryPath: string): Promise<boolean> {
  return (await statExisting(path.join(directoryPath, ".git"))) !== null;
}

export async function isSupportedGitRepo(cwd: string): Promise<boolean> {
  try {
    const [insideWorkTree, bareRepository] = await Promise.all([
      exec("git", ["rev-parse", "--is-inside-work-tree"], cwd),
      exec("git", ["rev-parse", "--is-bare-repository"], cwd),
    ]);
    return insideWorkTree.trim() === "true" && bareRepository.trim() === "false";
  } catch {
    return false;
  }
}
