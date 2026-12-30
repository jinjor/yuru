import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Topics } from "./topics.js";

export function createTopicsChannels(topics: Topics): {
  "topics:state": ChannelSource<ChannelTypes["topics:state"]>;
  "topics:worktrees": ChannelSource<ChannelTypes["topics:worktrees"]>;
  "topics:pullRequests": ChannelSource<ChannelTypes["topics:pullRequests"]>;
} {
  return {
    "topics:state": { load: () => topics.getState() },
    "topics:worktrees": { load: (topicId) => topics.listTopicWorktrees(topicId) },
    "topics:pullRequests": { load: (topicId) => topics.countTopicPullRequests(topicId) },
  };
}
