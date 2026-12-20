import Type from "typebox";
import { FilePath, RepoId, TopicId, WorktreeId } from "./arg-names.js";

// Yuru の中心のモデル。Repo ごとに、素のターミナルを開く main と、作業単位の Topic が並ぶ。
// Topic は複数の session と worktree、Bookmarks を持つ。worktree は作成時から main を含み、
// session が作った worktree や紐づけた worktree が増えていく (別の repo の worktree も含みうる)。

export type TopicNameError = { kind: "empty-name" } | { kind: "topic-not-found" };

// 左ペインで選んでいるもの。repo の main か、topic。
export type WorkspaceSelection =
  | { kind: "main"; repoId: string }
  | { kind: "topic"; topicId: string };

export interface TopicListItem {
  topicId: string;
  repoId: string;
  name: string;
  // 右ペインで最後に選んでいた worktree。まだ選んでいなければ null (main を選ぶ)。
  selectedWorktreeId: string | null;
}

export interface WorkspaceState {
  // 登録された repo の topic。repo ごとの表示順のまま並ぶ。
  topics: TopicListItem[];
  // 最後に選んでいたもの。一度も選んでいなければ null。
  selection: WorkspaceSelection | null;
}

// topic に紐づく worktree 1 件。main は常に先頭にいる。
export interface TopicWorktree {
  worktreeId: string;
  worktreePath: string;
  repoId: string;
  // main か、worktree のディレクトリ名。
  name: string;
  // topic と別の repo の worktree なら、その repo の名前。同じ repo なら null。
  otherRepoName: string | null;
  // 画面に出す名前。別の repo なら repo 名/worktree 名。
  label: string;
  branch: string | null;
  headSha: string | null;
  isMain: boolean;
  // この topic の session が作った worktree か。topic を閉じるときに消すかを決める。
  createdByTopic: boolean;
}

// topic の worktree の PR を状態ごとに数えたもの。Approved は open に含める。
export interface TopicPullRequestCounts {
  open: number;
  draft: number;
  merged: number;
  closed: number;
}

// topic を閉じると消える worktree。dirty なら未コミットの変更ごと消える。
export interface TopicCloseTarget {
  worktreeId: string;
  label: string;
  worktreePath: string;
  dirty: boolean;
}

// ターミナルのパスのリンクの行き先。path は worktree 内なら worktree 基準の相対パス、外なら
// 絶対パス (外のファイルも worktreeId の画面で開く)。choose は、topic の複数の worktree に
// 同じ相対パスがあり、どれで開くかを選ばせる。
export type TopicPathTarget =
  | { kind: "file" | "directory"; worktreeId: string; path: string }
  | { kind: "choose"; path: string; worktreeIds: string[] };

const TopicName = Type.String();
const Selection = Type.Union([
  Type.Object({ kind: Type.Literal("main"), repoId: RepoId }),
  Type.Object({ kind: Type.Literal("topic"), topicId: TopicId }),
]);

export const workspaceContract = {
  invokes: {
    // 新しい topic を repo の先頭に作る。作った topic には main だけが紐づく。
    "workspace:createTopic": {
      args: Type.Tuple([RepoId, TopicName]),
      result: Type.Unsafe<{ topicId: string }>({}),
      error: Type.Unsafe<TopicNameError>({}),
    },
    "workspace:renameTopic": {
      args: Type.Tuple([TopicId, TopicName]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<TopicNameError>({}),
    },
    // 並び替え後の、その repo の全 topic の ID。今ある topic と食い違えば保存しない。
    "workspace:reorderTopics": {
      args: Type.Tuple([RepoId, Type.Array(TopicId)]),
      result: Type.Unsafe<void>({}),
    },
    // topic を閉じたときに消える worktree。確認ダイアログに出す。
    "workspace:listTopicCloseTargets": {
      args: Type.Tuple([TopicId]),
      result: Type.Unsafe<TopicCloseTarget[]>({}),
    },
    // topic を閉じる。session の runtime を止め、topic の session が作った worktree を消し、
    // Bookmarks を消す。main と外で作られた worktree、agent の session 履歴は残る。
    "workspace:closeTopic": {
      args: Type.Tuple([TopicId]),
      result: Type.Unsafe<void>({}),
    },
    "workspace:saveSelection": {
      args: Type.Tuple([Selection]),
      result: Type.Unsafe<void>({}),
    },
    "workspace:saveSelectedWorktree": {
      args: Type.Tuple([TopicId, WorktreeId]),
      result: Type.Unsafe<void>({}),
    },
    // ターミナルのパスのリンクの行き先。相対パスは topic の repo のルート基準。開けなければ null。
    "workspace:resolveTopicPath": {
      args: Type.Tuple([TopicId, FilePath]),
      result: Type.Unsafe<TopicPathTarget | null>({}),
    },
  },
  topics: {
    // topic の一覧と、最後に選んでいたもの。
    "workspace:state": {
      params: Type.Tuple([]),
      value: Type.Unsafe<WorkspaceState>({}),
    },
    // topic に紐づく worktree。先頭が main。
    "workspace:topicWorktrees": {
      params: Type.Tuple([TopicId]),
      value: Type.Unsafe<TopicWorktree[]>({}),
    },
    "workspace:topicPullRequests": {
      params: Type.Tuple([TopicId]),
      value: Type.Unsafe<TopicPullRequestCounts>({}),
    },
  },
};
