import { toSessionKey } from "../../session-identity.js";
import { toWorktreePathKey } from "../../worktree-identity.js";
import {
  loadMetadata,
  saveMetadata,
  type PrimarySessionMetadata,
  type TaskWorktreeMetadata,
} from "../../metadata.js";

// metadata.json のうち、task worktree ごとに結び付けた primary session の記録。

export function loadTaskWorktrees(): TaskWorktreeMetadata[] {
  return loadMetadata().taskWorktrees;
}

export function upsertTaskWorktree(repoId: string, worktreePath: string): void {
  const metadata = loadMetadata();
  const worktreePathKey = toWorktreePathKey(worktreePath);
  const existing = metadata.taskWorktrees.find(
    (entry) => toWorktreePathKey(entry.worktreePath) === worktreePathKey,
  );
  if (existing) {
    existing.repoId = repoId;
    existing.worktreePath = worktreePath;
  } else {
    metadata.taskWorktrees.push({ repoId, worktreePath, primarySessions: [] });
  }
  saveMetadata(metadata);
}

export function attachPrimarySessionByPath(
  worktreePath: string,
  primary: PrimarySessionMetadata,
): void {
  const metadata = loadMetadata();
  const worktreePathKey = toWorktreePathKey(worktreePath);
  const target = metadata.taskWorktrees.find(
    (entry) => toWorktreePathKey(entry.worktreePath) === worktreePathKey,
  );
  if (!target) {
    return;
  }
  for (const entry of metadata.taskWorktrees) {
    if (entry !== target) {
      entry.primarySessions = entry.primarySessions.filter(
        (session) => !samePrimarySession(session, primary),
      );
    }
  }
  if (!target.primarySessions.some((session) => samePrimarySession(session, primary))) {
    target.primarySessions.push(primary);
  }
  saveMetadata(metadata);
}

export function detachPrimarySessionByPath(
  worktreePath: string,
  primary: PrimarySessionMetadata,
): void {
  const metadata = loadMetadata();
  const worktreePathKey = toWorktreePathKey(worktreePath);
  const target = metadata.taskWorktrees.find(
    (entry) => toWorktreePathKey(entry.worktreePath) === worktreePathKey,
  );
  if (!target) {
    return;
  }

  const primarySessions = target.primarySessions.filter(
    (session) => !samePrimarySession(session, primary),
  );
  if (primarySessions.length === target.primarySessions.length) {
    return;
  }
  target.primarySessions = primarySessions;
  saveMetadata(metadata);
}

// 送られた key の順をその worktree の primary session の並びとして書く。今ある session と
// 顔ぶれが同じ時だけ書き、違うなら、ドラッグ中に session が増減した古い一覧から来た並びで、
// 他の変更を巻き込んで上書きしてしまうため、何も書かずに false を返す。
export function savePrimarySessionOrder(
  worktreePath: string,
  agentSessionKeys: readonly string[],
): boolean {
  const metadata = loadMetadata();
  const worktreePathKey = toWorktreePathKey(worktreePath);
  const target = metadata.taskWorktrees.find(
    (entry) => toWorktreePathKey(entry.worktreePath) === worktreePathKey,
  );
  if (!target) {
    return false;
  }
  const sessionsByKey = new Map(
    target.primarySessions.map((session) => [
      toSessionKey(session.provider, session.agentSessionId),
      session,
    ]),
  );
  const nextPrimarySessions = agentSessionKeys
    .map((agentSessionKey) => sessionsByKey.get(agentSessionKey))
    .filter((session) => session !== undefined);
  // 今ある session に無い key が混ざっていれば 1 つ目で、数が足りない・重複していれば
  // 2 つ目で落ちる。両方を通るのは顔ぶれが同じ時だけ。
  if (
    nextPrimarySessions.length !== agentSessionKeys.length ||
    new Set(agentSessionKeys).size !== sessionsByKey.size
  ) {
    return false;
  }
  target.primarySessions = nextPrimarySessions;
  saveMetadata(metadata);
  return true;
}

function samePrimarySession(a: PrimarySessionMetadata, b: PrimarySessionMetadata): boolean {
  return a.provider === b.provider && a.agentSessionId === b.agentSessionId;
}

export function removeTaskWorktreeByPath(worktreePath: string): void {
  const metadata = loadMetadata();
  const worktreePathKey = toWorktreePathKey(worktreePath);
  const next = metadata.taskWorktrees.filter(
    (entry) => toWorktreePathKey(entry.worktreePath) !== worktreePathKey,
  );
  if (next.length === metadata.taskWorktrees.length) {
    return;
  }
  metadata.taskWorktrees = next;
  saveMetadata(metadata);
}

// shouldRemove が true を返す記録を消し、消した数を返す。
export function removeTaskWorktrees(
  shouldRemove: (entry: TaskWorktreeMetadata) => boolean,
): number {
  const metadata = loadMetadata();
  const next = metadata.taskWorktrees.filter((entry) => !shouldRemove(entry));
  const removedCount = metadata.taskWorktrees.length - next.length;
  if (removedCount > 0) {
    metadata.taskWorktrees = next;
    saveMetadata(metadata);
  }
  return removedCount;
}
