import Type, { type TSchema } from "typebox";
import { Oid, WorktreeId } from "./arg-names.js";
import type { Result } from "./result.js";

// commit に紐づく PR 1 件。カードに出す分だけを持つ。
export interface PullRequestSummary {
  status: GitHubPullRequest;
  title: string;
  // 本文を平文にしたもの。
  bodyText: string;
}

// バッジに出す GitHub の Issue / PR。issue と PR は番号の名前空間を共有するので、
// URL のパス (/issues/ か /pull/) ではなく GitHub の応答で種別が決まる。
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

// worktree のバッジに出るのは常に PR。
export type GitHubPullRequest = Extract<GitHubItem, { kind: "pr" }>;

export interface GitHubInvokes {
  // その commit に紐づく PR。GitHub に問い合わせられないとき (gh が無い・未認証・GitHub の
  // repository でない・通信失敗) は null。
  "github:findPullRequestsContainingCommit": {
    result: Result<PullRequestSummary[] | null>;
  };
}

export const gitHubInvokeArgs = {
  "github:findPullRequestsContainingCommit": Type.Tuple([WorktreeId, Oid]),
} satisfies { [K in keyof GitHubInvokes]: TSchema };
