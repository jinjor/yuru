import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { AgentId } from "../../../../src/shared/agents.ts";
import type { RepoListItem } from "../../../../src/shared/worktrees.ts";
import type { StoredTopic } from "../../../../src/main/services/workspace/index.ts";
import { UnlinkedWorktreeMonitor } from "../../../../src/main/services/workspace/unlinked-worktree-monitor.ts";

function repoList(taskNames: string[]): RepoListItem[] {
  return [
    {
      id: "repo",
      repoPath: "/repo",
      mainWorktree: {
        worktreeId: "repo:main",
        worktreePath: "/repo",
        name: "repo",
        branch: "main",
        headSha: null,
        isMainWorktree: true,
      },
      taskWorktrees: taskNames.map((name) => ({
        worktreeId: `repo:${name}`,
        worktreePath: `/repo/.yuru/worktrees/${name}`,
        name,
        branch: name,
        headSha: null,
      })),
    },
  ];
}

const topic: StoredTopic = {
  id: "topic",
  repoId: "repo",
  name: "Topic",
  sessions: [{ sessionId: "s", provider: "codex", agentSessionId: "codex-1", cwd: "/repo" }],
  worktrees: [],
  selectedWorktreeId: null,
};

function createMonitor(related: Map<string, { provider: AgentId; agentSessionId: string }[]>) {
  const linked: [string, string][] = [];
  const unlinked: string[] = [];
  const monitor = new UnlinkedWorktreeMonitor({
    loadTopics: () => [topic],
    linkCreatedWorktree: (topicId, worktreePath) => {
      linked.push([topicId, worktreePath]);
    },
    findRelatedSessions: async () => related,
    recordUnlinked: (worktree) => {
      unlinked.push(worktree.name);
    },
    recordFailure: (error) => {
      throw error;
    },
  });
  return { monitor, linked, unlinked };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("起動時からある紐づかない worktree は、すぐに一度だけ知らせる", () => {
  const { monitor, unlinked, linked } = createMonitor(new Map());

  monitor.observeRepoList(repoList(["old"]));
  monitor.observeRepoList(repoList(["old"]));

  assert.deepEqual(unlinked, ["old"]);
  assert.deepEqual(linked, []);
});

test("動いている間に増えた worktree は、作った session の topic に紐づけ、見つからなければ知らせる", async () => {
  const { monitor, unlinked, linked } = createMonitor(
    new Map([["/repo/.yuru/worktrees/made", [{ provider: "codex", agentSessionId: "codex-1" }]]]),
  );
  monitor.observeRepoList(repoList([]));

  monitor.observeRepoList(repoList(["made", "stray"]));
  assert.deepEqual(unlinked, []);
  await vi.advanceTimersByTimeAsync(3_000);

  assert.deepEqual(linked, [["topic", "/repo/.yuru/worktrees/made"]]);
  assert.deepEqual(unlinked, ["stray"]);
});
