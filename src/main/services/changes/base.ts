import { getHeadSha, getMergeBase, resolveBranchCommit } from "../../infra/git/repo.js";

export interface GitBaseBranch {
  branch: string;
  mergeBase: string;
}

const DEFAULT_BRANCH_CANDIDATES = ["main", "master"];

async function resolveDefaultBranch(cwd: string): Promise<{ branch: string; sha: string } | null> {
  for (const branch of DEFAULT_BRANCH_CANDIDATES) {
    const sha = await resolveBranchCommit(cwd, branch);
    if (sha) {
      return { branch, sha };
    }
  }
  return null;
}

// 差分の基準は local の default branch に固定する。remote-tracking ref は見ないので、
// clone の仕方や fetch の状況に左右されない。stacked branch でも parent を推測せず、
// default branch からの全差分として表示する。
export async function resolveGitBaseBranch(cwd: string): Promise<GitBaseBranch | null> {
  const [head, base] = await Promise.all([getHeadSha(cwd), resolveDefaultBranch(cwd)]);
  if (!head || !base) {
    return null;
  }

  const mergeBase = await getMergeBase(cwd, base.sha, head);
  return mergeBase ? { branch: base.branch, mergeBase } : null;
}
