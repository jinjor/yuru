import path from "path";
import { exec, isExitCode } from "../exec.js";
import { statExisting } from "../fs.js";

export async function resolveBranchCommit(cwd: string, branch: string): Promise<string | null> {
  try {
    const output = await exec(
      "git",
      ["rev-parse", "--verify", `refs/heads/${branch}^{commit}`],
      cwd,
    );
    return output.trim() || null;
  } catch (error) {
    if (isExitCode(error, 128)) {
      return null;
    }
    throw error;
  }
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
