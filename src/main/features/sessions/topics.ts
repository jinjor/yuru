import type { TopicSource } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

export function sessionsTopics(sessions: Sessions): {
  "sessions:rateLimitStops": TopicSource<"sessions:rateLimitStops">;
  "sessions:worktreeDetail": TopicSource<"sessions:worktreeDetail">;
  "sessions:suggested": TopicSource<"sessions:suggested">;
} {
  return {
    "sessions:rateLimitStops": { load: () => sessions.getRateLimitStops() },
    "sessions:worktreeDetail": {
      load: (worktreeId) => sessions.getWorktreeDetail(worktreeId),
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
