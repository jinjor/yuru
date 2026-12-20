import assert from "node:assert/strict";
import { test } from "vitest";
import type { StoredTopic } from "../../../../src/main/services/workspace/index.ts";
import {
  linkStoredWorktree,
  removeStoredTopic,
  removeUnresolvedStoredSessions,
  reorderStoredTopics,
  unlinkStoredWorktree,
} from "../../../../src/main/services/workspace/topic-records.ts";

function topic(id: string, repoId: string, overrides: Partial<StoredTopic> = {}): StoredTopic {
  return {
    id,
    repoId,
    name: id,
    sessions: [],
    worktrees: [],
    selectedWorktreeId: null,
    ...overrides,
  };
}

test("reorderStoredTopics は repo の topic だけを並べ替え、別の repo の位置を変えない", () => {
  const workspace = {
    topics: [topic("a1", "a"), topic("b1", "b"), topic("a2", "a"), topic("a3", "a")],
    selection: null,
  };

  assert.equal(reorderStoredTopics(workspace, "a", ["a3", "a1", "a2"]), true);
  assert.deepEqual(
    workspace.topics.map((entry) => entry.id),
    ["a3", "b1", "a1", "a2"],
  );
});

test("reorderStoredTopics は顔ぶれが食い違えば書き換えない", () => {
  const workspace = { topics: [topic("a1", "a"), topic("a2", "a")], selection: null };

  assert.equal(reorderStoredTopics(workspace, "a", ["a2"]), false);
  assert.equal(reorderStoredTopics(workspace, "a", ["a2", "a2"]), false);
  assert.equal(reorderStoredTopics(workspace, "a", ["a2", "x"]), false);
  assert.deepEqual(
    workspace.topics.map((entry) => entry.id),
    ["a1", "a2"],
  );
});

test("removeStoredTopic は選んでいた topic を閉じたら、同じ repo の topic、別の repo の topic、main の順に選び直す", () => {
  const sameRepo = {
    topics: [topic("a1", "a"), topic("b1", "b"), topic("a2", "a")],
    selection: { kind: "topic" as const, topicId: "a1" },
  };
  removeStoredTopic(sameRepo, "a1");
  assert.deepEqual(sameRepo.selection, { kind: "topic", topicId: "a2" });

  const otherRepo = {
    topics: [topic("a1", "a"), topic("b1", "b")],
    selection: { kind: "topic" as const, topicId: "a1" },
  };
  removeStoredTopic(otherRepo, "a1");
  assert.deepEqual(otherRepo.selection, { kind: "topic", topicId: "b1" });

  const none = { topics: [topic("a1", "a")], selection: { kind: "topic" as const, topicId: "a1" } };
  removeStoredTopic(none, "a1");
  assert.deepEqual(none.selection, { kind: "main", repoId: "a" });
});

test("linkStoredWorktree は二重に紐づけず、作成元の印だけを強める", () => {
  const entry = topic("t", "a");

  assert.equal(linkStoredWorktree(entry, "/w", false), true);
  assert.equal(linkStoredWorktree(entry, "/w", false), false);
  assert.equal(linkStoredWorktree(entry, "/w", true), true);
  assert.equal(linkStoredWorktree(entry, "/w", false), false);
  assert.deepEqual(entry.worktrees, [{ worktreePath: "/w", createdByTopic: true }]);
});

test("unlinkStoredWorktree はすべての topic から紐づけを外す", () => {
  const workspace = {
    topics: [
      topic("t1", "a", { worktrees: [{ worktreePath: "/w", createdByTopic: true }] }),
      topic("t2", "a", { worktrees: [{ worktreePath: "/w", createdByTopic: false }] }),
    ],
    selection: null,
  };

  assert.equal(unlinkStoredWorktree(workspace, "/w"), true);
  assert.deepEqual(
    workspace.topics.map((entry) => entry.worktrees),
    [[], []],
  );
  assert.equal(unlinkStoredWorktree(workspace, "/w"), false);
});

test("removeUnresolvedStoredSessions は agent の session ID が無い session だけを消す", () => {
  const workspace = {
    topics: [
      topic("t", "a", {
        sessions: [
          { sessionId: "s1", provider: "claude", agentSessionId: null, cwd: "/r" },
          { sessionId: "s2", provider: "codex", agentSessionId: "c", cwd: "/r" },
        ],
      }),
    ],
    selection: null,
  };

  assert.equal(removeUnresolvedStoredSessions(workspace), true);
  assert.deepEqual(
    workspace.topics[0].sessions.map((session) => session.sessionId),
    ["s2"],
  );
});
