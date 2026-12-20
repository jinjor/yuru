import type { SidebarSelection } from "../../../shared/topics.js";
import type { StoredTopic, StoredTopicsFile } from "./store.js";

// topics.json の中身の書き換え。どれも書き換えたら true を返す。

export function findStoredTopic(stored: StoredTopicsFile, topicId: string): StoredTopic | null {
  return stored.topics.find((topic) => topic.id === topicId) ?? null;
}

// 並び替え後の、その repo の全 topic の ID。今ある topic と食い違えば書き換えない。
export function reorderStoredTopics(
  stored: StoredTopicsFile,
  repoId: string,
  topicIds: readonly string[],
): boolean {
  const positions = stored.topics.flatMap((topic, index) =>
    topic.repoId === repoId ? [index] : [],
  );
  const topicsById = new Map(
    positions.map((index) => [stored.topics[index].id, stored.topics[index]]),
  );
  const reordered = topicIds.flatMap((topicId) => topicsById.get(topicId) ?? []);
  if (
    topicIds.length !== positions.length ||
    new Set(topicIds).size !== topicIds.length ||
    reordered.length !== positions.length
  ) {
    return false;
  }
  positions.forEach((position, index) => {
    stored.topics[position] = reordered[index];
  });
  return true;
}

// 閉じた topic を選んでいたときの次の選択。同じ repo の topic、別の repo の topic、どちらも
// なければ閉じた topic の repo の main。
function fallbackSelection(topics: readonly StoredTopic[], closed: StoredTopic): SidebarSelection {
  const next = topics.find((topic) => topic.repoId === closed.repoId) ?? topics.at(0) ?? null;
  return next ? { kind: "topic", topicId: next.id } : { kind: "main", repoId: closed.repoId };
}

export function removeStoredTopic(stored: StoredTopicsFile, topicId: string): boolean {
  const closed = findStoredTopic(stored, topicId);
  if (!closed) {
    return false;
  }
  stored.topics = stored.topics.filter((topic) => topic.id !== topicId);
  if (stored.selection?.kind === "topic" && stored.selection.topicId === topicId) {
    stored.selection = fallbackSelection(stored.topics, closed);
  }
  return true;
}

// worktree を topic に紐づける。すでに紐づいていれば、作成元の印だけを強める。worktreePath は
// path.resolve 済み。
export function linkStoredWorktree(
  topic: StoredTopic,
  worktreePath: string,
  createdByTopic: boolean,
): boolean {
  const existing = topic.worktrees.find((worktree) => worktree.worktreePath === worktreePath);
  if (!existing) {
    topic.worktrees.push({ worktreePath, createdByTopic });
    return true;
  }
  if (existing.createdByTopic || !createdByTopic) {
    return false;
  }
  existing.createdByTopic = true;
  return true;
}

// worktree の紐づけを、すべての topic から外す。worktreePath は path.resolve 済み。
export function unlinkStoredWorktree(stored: StoredTopicsFile, worktreePath: string): boolean {
  let changed = false;
  for (const topic of stored.topics) {
    const remaining = topic.worktrees.filter((worktree) => worktree.worktreePath !== worktreePath);
    if (remaining.length !== topic.worktrees.length) {
      topic.worktrees = remaining;
      changed = true;
    }
  }
  return changed;
}

// agent が session を作る前に終わった session は resume できないので消す。
export function removeUnresolvedStoredSessions(stored: StoredTopicsFile): boolean {
  let changed = false;
  for (const topic of stored.topics) {
    const resolved = topic.sessions.filter((session) => session.agentSessionId !== null);
    if (resolved.length !== topic.sessions.length) {
      topic.sessions = resolved;
      changed = true;
    }
  }
  return changed;
}
