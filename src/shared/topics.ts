import Type from "typebox";
import { FilePath, RepoId, TopicId, WorktreeId } from "./arg-names.js";
import type { ResolvedWorktreePathLink } from "./worktree-files.js";

export type { ResolvedWorktreePathLink };

export type TopicNameError = { kind: "empty-name" } | { kind: "topic-not-found" };

export type SidebarSelection =
  | { kind: "main"; repoId: string }
  | { kind: "topic"; topicId: string };

export interface TopicListItem {
  topicId: string;
  repoId: string;
  name: string;
  selectedWorktreeId: string | null;
}

export interface TopicsState {
  topics: TopicListItem[];
  selection: SidebarSelection | null;
}

export interface TopicWorktree {
  worktreeId: string;
  worktreePath: string;
  repoId: string;
  name: string;
  otherRepoName: string | null;
  label: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
  createdByTopic: boolean;
}

export interface TopicPullRequestCounts {
  open: number;
  draft: number;
  merged: number;
  closed: number;
}

export interface TopicCloseTarget {
  worktreeId: string;
  label: string;
  worktreePath: string;
  dirty: boolean;
}

const TopicName = Type.String();
const Selection = Type.Union([
  Type.Object({ kind: Type.Literal("main"), repoId: RepoId }),
  Type.Object({ kind: Type.Literal("topic"), topicId: TopicId }),
]);

export const topicsContract = {
  invokes: {
    "topics:create": {
      args: Type.Tuple([RepoId, TopicName]),
      result: Type.Unsafe<{ topicId: string }>({}),
      error: Type.Unsafe<TopicNameError>({}),
    },
    "topics:rename": {
      args: Type.Tuple([TopicId, TopicName]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<TopicNameError>({}),
    },
    "topics:reorder": {
      args: Type.Tuple([RepoId, Type.Array(TopicId)]),
      result: Type.Unsafe<void>({}),
    },
    "topics:listCloseTargets": {
      args: Type.Tuple([TopicId]),
      result: Type.Unsafe<TopicCloseTarget[]>({}),
    },
    "topics:close": {
      args: Type.Tuple([TopicId]),
      result: Type.Unsafe<void>({}),
    },
    "topics:saveSelection": {
      args: Type.Tuple([Selection]),
      result: Type.Unsafe<void>({}),
    },
    "topics:saveSelectedWorktree": {
      args: Type.Tuple([TopicId, WorktreeId]),
      result: Type.Unsafe<void>({}),
    },
    "topics:resolvePathLink": {
      args: Type.Tuple([TopicId, FilePath]),
      result: Type.Unsafe<ResolvedWorktreePathLink[]>({}),
    },
  },
  channels: {
    "topics:state": {
      params: Type.Tuple([]),
      value: Type.Unsafe<TopicsState>({}),
    },
    "topics:worktrees": {
      params: Type.Tuple([TopicId]),
      value: Type.Unsafe<TopicWorktree[]>({}),
    },
    "topics:pullRequests": {
      params: Type.Tuple([TopicId]),
      value: Type.Unsafe<TopicPullRequestCounts>({}),
    },
  },
};
