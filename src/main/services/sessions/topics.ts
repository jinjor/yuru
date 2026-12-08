import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Sessions } from "./sessions.js";

export function sessionsTopics(sessions: Sessions): {
  "sessions:rateLimitStops": TopicSource<TopicTypes["sessions:rateLimitStops"]>;
  "sessions:worktreeSessions": TopicSource<TopicTypes["sessions:worktreeSessions"]>;
  "sessions:suggested": TopicSource<TopicTypes["sessions:suggested"]>;
} {
  return {
    "sessions:rateLimitStops": { load: () => sessions.getRateLimitStops() },
    "sessions:worktreeSessions": {
      load: (worktreeId) => sessions.getWorktreeSessions(worktreeId),
      warnOnChangeFailure: true,
    },
    "sessions:suggested": {
      load: (worktreeId, primarySessionKeys) =>
        worktreeId === null ? [] : sessions.suggestedSessions(worktreeId, primarySessionKeys),
      attach:
        ([worktreeId, primarySessionKeys]) =>
        () => {
          if (worktreeId !== null) {
            sessions.forgetSuggestedSessions(worktreeId, primarySessionKeys);
          }
        },
    },
  };
}
