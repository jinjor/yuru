import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Sessions } from "./sessions.js";

export function sessionsTopics(sessions: Sessions): {
  "sessions:topicSessions": TopicSource<TopicTypes["sessions:topicSessions"]>;
  "sessions:mainTerminals": TopicSource<TopicTypes["sessions:mainTerminals"]>;
} {
  return {
    "sessions:topicSessions": {
      load: (topicId) => sessions.getTopicSessions(topicId),
      warnOnChangeFailure: true,
    },
    "sessions:mainTerminals": { load: (repoId) => sessions.listMainTerminals(repoId) },
  };
}
