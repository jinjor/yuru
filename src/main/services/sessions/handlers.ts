import type { IpcHandler } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

type SessionsIpcName =
  | "sessions:create"
  | "sessions:resume"
  | "sessions:detach"
  | "sessions:reorder"
  | "sessions:reorderTabs"
  | "sessions:openTerminal";

export function createSessionsHandlers(sessions: Sessions): {
  [K in SessionsIpcName]: IpcHandler<K>;
} {
  return {
    "sessions:create": (topicId, provider) => sessions.createTopicSession(topicId, provider),
    "sessions:resume": (topicId, sessionId) => sessions.resumeTopicSession(topicId, sessionId),
    "sessions:detach": (topicId, sessionId) => sessions.detachTopicSession(topicId, sessionId),
    "sessions:reorder": (topicId, sessionIds) => sessions.reorderTopicSessions(topicId, sessionIds),
    "sessions:reorderTabs": (topicId, terminalRuntimeIds) =>
      sessions.reorderTopicTabs(topicId, terminalRuntimeIds),
    "sessions:openTerminal": (topicId) => sessions.openTopicTerminal(topicId),
  };
}
