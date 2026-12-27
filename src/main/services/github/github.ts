import type { PullRequestSummary } from "../../../shared/github.js";
import {
  findPullRequestsContainingCommit,
  getGitHubRepoSlug,
  parseGitHubItemUrl,
  type GitHubTarget,
} from "./api.js";
import { GitHubStatus } from "./github-status.js";
import type { Errors } from "../errors/index.js";

export class GitHub {
  private readonly gitHubStatus: GitHubStatus;

  constructor(services: { errors: Errors }) {
    const { errors } = services;
    this.gitHubStatus = new GitHubStatus({
      onFailed: (error) => {
        errors.recordAppWarning(errors.formatAppError(error));
      },
    });
  }

  getGitHubStatus(): GitHubStatus {
    return this.gitHubStatus;
  }

  findPullRequestsContainingCommit(
    repoPath: string,
    oid: string,
  ): Promise<PullRequestSummary[] | null> {
    return findPullRequestsContainingCommit(repoPath, oid);
  }

  getRepoSlug(repoPath: string): Promise<string | null> {
    return getGitHubRepoSlug(repoPath);
  }

  parseItemUrl(url: string): GitHubTarget | null {
    return parseGitHubItemUrl(url);
  }
}
