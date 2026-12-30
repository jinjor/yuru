import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Sessions } from "./sessions.js";

export function createSessionsChannels(sessions: Sessions): {
  "sessions:topicSessions": ChannelSource<ChannelTypes["sessions:topicSessions"]>;
  "sessions:mainTerminals": ChannelSource<ChannelTypes["sessions:mainTerminals"]>;
} {
  return {
    "sessions:topicSessions": {
      load: (topicId) => sessions.getTopicSessions(topicId),
      warnOnChangeFailure: true,
    },
    "sessions:mainTerminals": { load: (repoId) => sessions.listMainTerminals(repoId) },
  };
}
