import assert from "node:assert/strict";
import { test } from "vitest";
import type { StoredTopic } from "../../../../src/main/services/topics/index.ts";
import {
  linkStoredWorktree,
  removeStoredTopic,
  removeUnresolvedStoredSessions,
  reorderStoredTopics,
  unlinkStoredWorktree,
} from "../../../../src/main/services/topics/topic-records.ts";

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
  const stored = {
    topics: [topic("a1", "a"), topic("b1", "b"), topic("a2", "a"), topic("a3", "a")],
    selection: null,
  };

  assert.equal(reorderStoredTopics(stored, "a", ["a3", "a1", "a2"]), true);
  assert.deepEqual(
    stored.topics.map((entry) => entry.id),
    ["a3", "b1", "a1", "a2"],
  );
});

test("reorderStoredTopics は顔ぶれが食い違えば書き換えない", () => {
  const stored = { topics: [topic("a1", "a"), topic("a2", "a")], selection: null };

  assert.equal(reorderStoredTopics(stored, "a", ["a2"]), false);
  assert.equal(reorderStoredTopics(stored, "a", ["a2", "a2"]), false);
  assert.equal(reorderStoredTopics(stored, "a", ["a2", "x"]), false);
  assert.deepEqual(
    stored.topics.map((entry) => entry.id),
    ["a1", "a2"],
  );
});

test("removeStoredTopic は選んでいた topic を閉じたら未選択にし、別の topic を選んでいれば選択を保つ", () => {
  const selected = {
    topics: [topic("a1", "a"), topic("a2", "a")],
    selection: { kind: "topic" as const, topicId: "a1" },
  };
  removeStoredTopic(selected, "a1");
  assert.equal(selected.selection, null);

  const unselected = {
    topics: [topic("a1", "a"), topic("a2", "a")],
    selection: { kind: "topic" as const, topicId: "a2" },
  };
  removeStoredTopic(unselected, "a1");
  assert.deepEqual(unselected.selection, { kind: "topic", topicId: "a2" });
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
  const stored = {
    topics: [
      topic("t1", "a", { worktrees: [{ worktreePath: "/w", createdByTopic: true }] }),
      topic("t2", "a", { worktrees: [{ worktreePath: "/w", createdByTopic: false }] }),
    ],
    selection: null,
  };

  assert.equal(unlinkStoredWorktree(stored, "/w"), true);
  assert.deepEqual(
    stored.topics.map((entry) => entry.worktrees),
    [[], []],
  );
  assert.equal(unlinkStoredWorktree(stored, "/w"), false);
});

test("removeUnresolvedStoredSessions は agent の session ID が無い session だけを消す", () => {
  const stored = {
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

  assert.equal(removeUnresolvedStoredSessions(stored), true);
  assert.deepEqual(
    stored.topics[0].sessions.map((session) => session.sessionId),
    ["s2"],
  );
});
