import type { TopicSessionItem } from "../../shared/sessions";

// タブに出るのは runtime を持つ session だけなので、タブの並びをそのまま全体 (ホーム) の並びには
// できない。落とした場所の左隣のタブを目印にして、全体の並びでもそのタブの直後へ移す。左端に
// 落とした時は目印がいないので全体の先頭へ移す。こうすると、タブで見えている session の相対順は
// ドラッグしたとおりになり、動かした 1 件を除いて、タブに出ていない session の相対順も変わらない。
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

// 並び替えた後、main がどういう並びにするかを先回りして描くための並び。sessionIds の順に並べ、
// そこに無い session (ドラッグ中に増えたもの) は末尾に残す。
export function sortSessionsByIds(
  sessions: readonly TopicSessionItem[],
  sessionIds: readonly string[],
): TopicSessionItem[] {
  const orderById = new Map(sessionIds.map((sessionId, index) => [sessionId, index]));
  const getSortOrder = (session: TopicSessionItem): number =>
    orderById.get(session.sessionId) ?? sessionIds.length;
  return [...sessions].sort((a, b) => getSortOrder(a) - getSortOrder(b));
}
