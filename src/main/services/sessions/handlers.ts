import type { IpcHandler } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

type SessionsIpcName =
  | "sessions:create"
  | "sessions:resume"
  | "sessions:detach"
  | "sessions:reorderTabs"
  | "sessions:openTerminal";

export function createSessionsHandlers(sessions: Sessions): {
  [K in SessionsIpcName]: IpcHandler<K>;
} {
  return {
    "sessions:create": (topicId, provider) => sessions.createTopicSession(topicId, provider),
    "sessions:resume": (topicId, sessionId) => sessions.resumeTopicSession(topicId, sessionId),
    "sessions:detach": (topicId, sessionId) => sessions.detachTopicSession(topicId, sessionId),
    "sessions:reorderTabs": (topicId, tabOrder) => sessions.reorderTopicTabs(topicId, tabOrder),
    "sessions:openTerminal": (topicId) => sessions.openTopicTerminal(topicId),
  };
}
