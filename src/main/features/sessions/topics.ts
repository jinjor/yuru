import type { TopicSource } from "../../../shared/ipc.js";
import type { Sessions } from "./sessions.js";

export function sessionsTopics(sessions: Sessions): {
  "usage:rateLimitStops": TopicSource<"usage:rateLimitStops">;
  "worktree:detail": TopicSource<"worktree:detail">;
  "worktreeSession:suggested": TopicSource<"worktreeSession:suggested">;
} {
  return {
    "usage:rateLimitStops": { load: () => sessions.getRateLimitStops() },
    "worktree:detail": {
      load: (worktreeId) => sessions.getWorktreeDetail(worktreeId),
      warnOnChangeFailure: true,
    },
    "worktreeSession:suggested": {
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
