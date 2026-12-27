import assert from "node:assert/strict";
import { test } from "vitest";
import type { RepoListItem } from "../../../../src/shared/worktrees.ts";
import type { StoredTopic } from "../../../../src/main/services/topics/index.ts";
import {
  listUnlinkedWorktrees,
  buildTopicWorktrees,
} from "../../../../src/main/services/topics/topic-worktrees.ts";

function repo(id: string, repoPath: string, taskNames: string[]): RepoListItem {
  return {
    id,
    repoPath,
    mainWorktree: {
      worktreeId: `${id}:main`,
      worktreePath: repoPath,
      name: repoPath.split("/").at(-1) ?? "",
      branch: "main",
      headSha: "sha",
      isMainWorktree: true,
    },
    taskWorktrees: taskNames.map((name) => ({
      worktreeId: `${id}:${name}`,
      worktreePath: `${repoPath}/.yuru/worktrees/${name}`,
      name,
      branch: name,
      headSha: "sha",
    })),
  };
}

function topic(worktrees: StoredTopic["worktrees"]): StoredTopic {
  return {
    id: "topic",
    repoId: "app",
    name: "Topic",
    sessions: [],
    worktrees,
    selectedWorktreeId: null,
  };
}

const repoList = [repo("app", "/repos/app", ["fix-a", "fix-b"]), repo("lib", "/repos/lib", ["x"])];

test("buildTopicWorktrees は main を先頭に、紐づく worktree を紐づけた順に返し、別 repo には repo 名を付ける", () => {
  const worktrees = buildTopicWorktrees(
    topic([
      { worktreePath: "/repos/app/.yuru/worktrees/fix-b", createdByTopic: true },
      { worktreePath: "/repos/lib/.yuru/worktrees/x", createdByTopic: false },
      { worktreePath: "/repos/lib", createdByTopic: false },
    ]),
    repoList,
  );

  assert.deepEqual(
    worktrees.map(({ label, name, otherRepoName, isMain, createdByTopic }) => ({
      label,
      name,
      otherRepoName,
      isMain,
      createdByTopic,
    })),
    [
      { label: "main", name: "main", otherRepoName: null, isMain: true, createdByTopic: false },
      { label: "fix-b", name: "fix-b", otherRepoName: null, isMain: false, createdByTopic: true },
      { label: "lib/x", name: "x", otherRepoName: "lib", isMain: false, createdByTopic: false },
      { label: "lib/main", name: "main", otherRepoName: "lib", isMain: false, createdByTopic: false },
    ],
  );
});

test("buildTopicWorktrees は Git から消えた worktree を出さず、repo が無ければ空", () => {
  assert.deepEqual(
    buildTopicWorktrees(
      topic([{ worktreePath: "/repos/app/.yuru/worktrees/gone", createdByTopic: true }]),
      repoList,
    ).map((worktree) => worktree.label),
    ["main"],
  );
  assert.deepEqual(buildTopicWorktrees(topic([]), [repo("lib", "/repos/lib", [])]), []);
});

test("listUnlinkedWorktrees はどの topic にも紐づかない main 以外の worktree を返す", () => {
  assert.deepEqual(
    listUnlinkedWorktrees(
      [topic([{ worktreePath: "/repos/app/.yuru/worktrees/fix-a", createdByTopic: true }])],
      repoList,
    ).map((worktree) => worktree.worktreeId),
    ["app:fix-b", "lib:x"],
  );
});
