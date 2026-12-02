import type { PullRequestSummary } from "../../../shared/github.js";
import type { Result } from "../../../shared/result.js";
import { findPullRequestsContainingCommit, getGitHubRepoSlug, parseGitHubItemUrl } from "./api.js";
import type { GitHubTarget } from "./github-status.js";
import type { Errors } from "../errors/index.js";

// その場で 1 回だけ GitHub に問い合わせる操作。巡回して手元の値を最新に保つのは GitHubStatus。
export class GitHub {
  private readonly errors: Errors;

  constructor(features: { errors: Errors }) {
    this.errors = features.errors;
  }

  // blame のカードに出す、その commit を含む PR。worktree の repo が GitHub に無ければ null。
  findPullRequestsContainingCommit(
    worktreeId: string,
    oid: string,
  ): Promise<Result<PullRequestSummary[] | null>> {
    return findPullRequestsContainingCommit(worktreeId, oid, this.errors);
  }

  // repo の GitHub 上の owner/name。GitHub に無ければ null。
  getRepoSlug(repoPath: string): Promise<string | null> {
    return getGitHubRepoSlug(repoPath);
  }

  // GitHub の Issue / PR の URL なら、その対象。
  parseItemUrl(url: string): GitHubTarget | null {
    return parseGitHubItemUrl(url);
  }
}
