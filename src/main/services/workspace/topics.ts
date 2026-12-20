import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Workspace } from "./workspace.js";

export function workspaceTopics(workspace: Workspace): {
  "workspace:state": TopicSource<TopicTypes["workspace:state"]>;
  "workspace:topicWorktrees": TopicSource<TopicTypes["workspace:topicWorktrees"]>;
  "workspace:topicPullRequests": TopicSource<TopicTypes["workspace:topicPullRequests"]>;
} {
  return {
    "workspace:state": { load: () => workspace.getWorkspaceState() },
    "workspace:topicWorktrees": { load: (topicId) => workspace.listTopicWorktrees(topicId) },
    "workspace:topicPullRequests": { load: (topicId) => workspace.countTopicPullRequests(topicId) },
  };
}
