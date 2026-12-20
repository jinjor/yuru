import type { IpcHandler } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

type SessionsChannel =
  | "sessions:create"
  | "sessions:resume"
  | "sessions:detach"
  | "sessions:reorder"
  | "sessions:openMainTerminal";

export function sessionsHandlers(sessions: Sessions): {
  [K in SessionsChannel]: IpcHandler<K>;
} {
  return {
    "sessions:create": (topicId, provider) => sessions.createTopicSession(topicId, provider),
    "sessions:resume": (topicId, sessionId) => sessions.resumeTopicSession(topicId, sessionId),
    "sessions:detach": (topicId, sessionId) => sessions.detachTopicSession(topicId, sessionId),
    "sessions:reorder": (topicId, sessionIds) => sessions.reorderTopicSessions(topicId, sessionIds),
    "sessions:openMainTerminal": (repoId) => sessions.openMainTerminal(repoId),
  };
}
