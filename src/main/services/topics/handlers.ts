import type { IpcHandler } from "../../../shared/ipc.js";
import type { Topics } from "./topics.js";

type TopicsIpcName =
  | "topics:create"
  | "topics:rename"
  | "topics:reorder"
  | "topics:listCloseTargets"
  | "topics:close"
  | "topics:saveSelectedTopic"
  | "topics:saveSelectedWorktree"
  | "topics:resolvePathLink";

export function createTopicsHandlers(topics: Topics): {
  [K in TopicsIpcName]: IpcHandler<K>;
} {
  return {
    "topics:create": (repoId, name) => topics.createTopic(repoId, name),
    "topics:rename": (topicId, name) => topics.renameTopic(topicId, name),
    "topics:reorder": (repoId, topicIds) => topics.reorderTopics(repoId, topicIds),
    "topics:listCloseTargets": (topicId) => topics.listTopicCloseTargets(topicId),
    "topics:close": (topicId) => topics.closeTopic(topicId),
    "topics:saveSelectedTopic": (topicId) => {
      topics.saveSelectedTopic(topicId);
    },
    "topics:saveSelectedWorktree": (topicId, worktreeId) => {
      topics.saveSelectedWorktree(topicId, worktreeId);
    },
    "topics:resolvePathLink": (topicId, rawPath) => topics.resolvePathLink(topicId, rawPath),
  };
}
