import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Sessions } from "./sessions.js";

export function sessionsTopics(sessions: Sessions): {
  "sessions:worktreeSessions": TopicSource<TopicTypes["sessions:worktreeSessions"]>;
  "sessions:suggested": TopicSource<TopicTypes["sessions:suggested"]>;
} {
  return {
    "sessions:worktreeSessions": {
      load: (worktreeId) => sessions.getWorktreeSessions(worktreeId),
      warnOnChangeFailure: true,
    },
    "sessions:suggested": {
      load: (worktreeId) => (worktreeId === null ? [] : sessions.getSuggestedSessions(worktreeId)),
      attach:
        ([worktreeId]) =>
        () => {
          if (worktreeId !== null) {
            sessions.forgetSuggestedSessions(worktreeId);
          }
        },
    },
  };
}
