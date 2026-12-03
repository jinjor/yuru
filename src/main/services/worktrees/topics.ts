import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { Worktrees } from "./worktrees.js";

export function worktreesTopics(worktrees: Worktrees): {
  "worktrees:repoList": TopicSource<TopicTypes["worktrees:repoList"]>;
  "worktrees:pullRequest": TopicSource<TopicTypes["worktrees:pullRequest"]>;
} {
  return {
    "worktrees:repoList": { load: () => worktrees.listRepos() },
    "worktrees:pullRequest": { load: (worktreeId) => worktrees.getPullRequest(worktreeId) },
  };
}
