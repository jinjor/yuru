import type { CommandHandler } from "../../../shared/ipc.js";
import type { GitHubStatus } from "./github-status.js";

export function githubHandlers(gitHubStatus: GitHubStatus): {
  "github:commitPullRequests": CommandHandler<"github:commitPullRequests">;
} {
  return {
    "github:commitPullRequests": (worktreeId, oid) =>
      gitHubStatus.commitPullRequests(worktreeId, oid),
  };
}
