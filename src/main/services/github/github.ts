import type { PullRequestSummary } from "../../../shared/github.js";
import type { Result } from "../../../shared/result.js";
import {
  findPullRequestsContainingCommit,
  getGitHubRepoSlug,
  parseGitHubItemUrl,
  type GitHubTarget,
} from "./api.js";
import { GitHubStatus } from "./github-status.js";
import type { Errors } from "../errors/index.js";
import type { Repos } from "../repos/index.js";
import { ok } from "../../result.js";

// GitHub への問い合わせ。その場で 1 回だけ問い合わせる操作を持ち、巡回して手元の値を最新に
// 保つ GitHubStatus を中に持つ。
export class GitHub {
  private readonly errors: Errors;
  private readonly repos: Repos;
  private readonly gitHubStatus: GitHubStatus;

  constructor(services: { errors: Errors; repos: Repos }) {
    this.errors = services.errors;
    this.repos = services.repos;
    this.gitHubStatus = new GitHubStatus({ errors: services.errors });
  }

  getGitHubStatus(): GitHubStatus {
    return this.gitHubStatus;
  }

  // blame のカードに出す、その commit を含む PR。worktree の repo が GitHub に無ければ null。
  async findPullRequestsContainingCommit(
    worktreeId: string,
    oid: string,
  ): Promise<Result<PullRequestSummary[] | null>> {
    const repo = this.repos.findByWorktreeId(worktreeId);
    if (!repo) {
      return ok(null);
    }
    return findPullRequestsContainingCommit(repo.repoPath, oid, this.errors);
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
