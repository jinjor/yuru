import assert from "node:assert/strict";
import { afterEach, beforeEach, test, vi } from "vitest";
import type { RepoListItem } from "../../../../src/shared/worktrees.ts";
import type { StoredTopic } from "../../../../src/main/services/topics/index.ts";
import { UnlinkedWorktreeMonitor } from "../../../../src/main/services/topics/unlinked-worktree-monitor.ts";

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

// topic は 1 つ。linkedNames に入れた worktree が、その topic に紐づいている。
function createMonitor() {
  const linkedNames: string[] = [];
  const unlinked: string[] = [];
  const topic = (): StoredTopic => ({
    id: "topic",
    repoId: "repo",
    name: "Topic",
    sessions: [],
    worktrees: linkedNames.map((name) => ({
      worktreePath: `/repo/.yuru/worktrees/${name}`,
      createdByTopic: true,
    })),
    selectedWorktreeId: null,
  });
  const monitor = new UnlinkedWorktreeMonitor({
    loadTopics: () => [topic()],
    recordUnlinked: (worktree) => {
      unlinked.push(worktree.name);
    },
  });
  return { monitor, linkedNames, unlinked };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("起動時からある紐づかない worktree は、すぐに一度だけ知らせる", () => {
  const { monitor, unlinked } = createMonitor();

  monitor.observeRepoList(repoList(["old"]));
  monitor.observeRepoList(repoList(["old"]));

  assert.deepEqual(unlinked, ["old"]);
});

test("動いている間に増えた worktree は、猶予の間に紐づかなかったものだけを知らせる", async () => {
  const { monitor, linkedNames, unlinked } = createMonitor();
  monitor.observeRepoList(repoList([]));

  monitor.observeRepoList(repoList(["made", "stray"]));
  linkedNames.push("made");
  assert.deepEqual(unlinked, []);
  await vi.advanceTimersByTimeAsync(3_000);

  assert.deepEqual(unlinked, ["stray"]);
});

test("知らせた worktree は、紐づくか消えるまで知らせ直さない", async () => {
  const { monitor, linkedNames, unlinked } = createMonitor();
  monitor.observeRepoList(repoList(["old"]));
  monitor.observeRepoList(repoList(["old"]));

  linkedNames.push("old");
  monitor.observeRepoList(repoList(["old"]));
  linkedNames.pop();
  monitor.observeRepoList(repoList(["old"]));
  await vi.advanceTimersByTimeAsync(3_000);

  assert.deepEqual(unlinked, ["old", "old"]);
});
