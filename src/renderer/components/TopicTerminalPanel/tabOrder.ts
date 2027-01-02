export function sortByIds<T>(
  items: readonly T[],
  getId: (item: T) => string,
  ids: readonly string[],
): T[] {
  const orderById = new Map(ids.map((id, index) => [id, index]));
  const getSortOrder = (item: T): number => orderById.get(getId(item)) ?? ids.length;
  return [...items].sort((a, b) => getSortOrder(a) - getSortOrder(b));
}

export function dropTab(
  sessionIds: readonly string[],
  droppedTabIds: readonly string[],
  movedTabId: string,
): string[] {
  return insertInactiveSessions(
    moveSessionByTabDrop(sessionIds, droppedTabIds, movedTabId),
    droppedTabIds,
  );
}

export function dropSession(
  droppedSessionIds: readonly string[],
  tabIds: readonly string[],
): string[] {
  const before = tabIds.filter((tabId) => droppedSessionIds.includes(tabId));
  const after = droppedSessionIds.filter((sessionId) => tabIds.includes(sessionId));
  return insertInactiveSessions(
    droppedSessionIds,
    tabIds.map((tabId) => after[before.indexOf(tabId)] ?? tabId),
  );
}

function moveSessionByTabDrop(
  sessionIds: readonly string[],
  droppedTabIds: readonly string[],
  movedTabId: string,
): readonly string[] {
  const before = sessionIds.filter((sessionId) => droppedTabIds.includes(sessionId));
  const after = droppedTabIds.filter((tabId) => sessionIds.includes(tabId));
  if (before.every((sessionId, index) => sessionId === after[index])) {
    return sessionIds;
  }
  const leftSessionId = after[after.indexOf(movedTabId) - 1];
  const rest = sessionIds.filter((sessionId) => sessionId !== movedTabId);
  const insertAt = leftSessionId === undefined ? 0 : rest.indexOf(leftSessionId) + 1;
  return [...rest.slice(0, insertAt), movedTabId, ...rest.slice(insertAt)];
}

function insertInactiveSessions(
  sessionIds: readonly string[],
  tabIds: readonly string[],
): string[] {
  const ordered: string[] = [];
  let insertedCount = 0;
  for (const tabId of tabIds) {
    const sessionIndex = sessionIds.indexOf(tabId);
    if (sessionIndex < 0) {
      ordered.push(tabId);
    } else {
      ordered.push(...sessionIds.slice(insertedCount, sessionIndex + 1));
      insertedCount = sessionIndex + 1;
    }
  }
  return [...ordered, ...sessionIds.slice(insertedCount)];
}
