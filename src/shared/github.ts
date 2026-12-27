export interface PullRequestSummary {
  status: GitHubPullRequest;
  title: string;
  bodyText: string;
}

export type GitHubItem =
  | {
      kind: "issue";
      number: number;
      state: "open" | "closed";
      url: string;
    }
  | {
      kind: "pr";
      number: number;
      state: "open" | "draft" | "merged" | "closed";
      isApproved: boolean;
      url: string;
    };

export type GitHubPullRequest = Extract<GitHubItem, { kind: "pr" }>;
