import type { TopicSessionItem } from "../../../shared/sessions";

export function reorderSessionsByTabDrop(
  sessionIds: readonly string[],
  tabSessionIds: readonly string[],
  movedSessionId: string,
): string[] {
  const leftTabId = tabSessionIds[tabSessionIds.indexOf(movedSessionId) - 1];
  const rest = sessionIds.filter((sessionId) => sessionId !== movedSessionId);
  const insertAt = leftTabId === undefined ? 0 : rest.indexOf(leftTabId) + 1;
  return [...rest.slice(0, insertAt), movedSessionId, ...rest.slice(insertAt)];
}

export function sortSessionsByIds(
  sessions: readonly TopicSessionItem[],
  sessionIds: readonly string[],
): TopicSessionItem[] {
  const orderById = new Map(sessionIds.map((sessionId, index) => [sessionId, index]));
  const getSortOrder = (session: TopicSessionItem): number =>
    orderById.get(session.sessionId) ?? sessionIds.length;
  return [...sessions].sort((a, b) => getSortOrder(a) - getSortOrder(b));
}
