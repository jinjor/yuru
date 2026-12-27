import type { PullRequestSummary } from "../../../shared/github.js";
import {
  findPullRequestsContainingCommit,
  getGitHubRepoSlug,
  parseGitHubItemUrl,
  type GitHubTarget,
} from "./api.js";
import { GitHubStatus } from "./github-status.js";
import type { Errors } from "../errors/index.js";

// GitHub への問い合わせ。その場で 1 回だけ問い合わせる操作を持ち、巡回して手元の値を最新に
// 保つ GitHubStatus を中に持つ。
export class GitHub {
  private readonly gitHubStatus: GitHubStatus;

  constructor(services: { errors: Errors }) {
    const { errors } = services;
    this.gitHubStatus = new GitHubStatus({
      // 巡回は利用者の操作と関係なく動くので、失敗は警告に残し、次の巡回でやり直す。
      onFailed: (error) => {
        errors.recordAppWarning(errors.formatAppError(error));
      },
    });
  }

  getGitHubStatus(): GitHubStatus {
    return this.gitHubStatus;
  }

  // その commit を含む PR。repo が GitHub に無ければ null。
  findPullRequestsContainingCommit(
    repoPath: string,
    oid: string,
  ): Promise<PullRequestSummary[] | null> {
    return findPullRequestsContainingCommit(repoPath, oid);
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
