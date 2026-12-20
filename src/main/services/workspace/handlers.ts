import type { IpcHandler } from "../../../shared/ipc.js";
import type { Workspace } from "./workspace.js";

type WorkspaceChannel =
  | "workspace:createTopic"
  | "workspace:renameTopic"
  | "workspace:reorderTopics"
  | "workspace:listTopicCloseTargets"
  | "workspace:closeTopic"
  | "workspace:saveSelection"
  | "workspace:saveSelectedWorktree"
  | "workspace:resolveTopicPath";

export function workspaceHandlers(workspace: Workspace): {
  [K in WorkspaceChannel]: IpcHandler<K>;
} {
  return {
    "workspace:createTopic": (repoId, name) => workspace.createTopic(repoId, name),
    "workspace:renameTopic": (topicId, name) => workspace.renameTopic(topicId, name),
    "workspace:reorderTopics": (repoId, topicIds) => workspace.reorderTopics(repoId, topicIds),
    "workspace:listTopicCloseTargets": (topicId) => workspace.listTopicCloseTargets(topicId),
    "workspace:closeTopic": (topicId) => workspace.closeTopic(topicId),
    "workspace:saveSelection": (selection) => {
      workspace.saveWorkspaceSelection(selection);
    },
    "workspace:saveSelectedWorktree": (topicId, worktreeId) => {
      workspace.saveSelectedWorktree(topicId, worktreeId);
    },
    "workspace:resolveTopicPath": (topicId, rawPath) =>
      workspace.resolveTopicPath(topicId, rawPath),
  };
}
