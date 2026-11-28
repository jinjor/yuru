import type { IpcHandler } from "../../../shared/ipc.js";
import type { GitHub } from "./github.js";

export function githubHandlers(gitHub: GitHub): {
  "github:findPullRequestsContainingCommit": IpcHandler<"github:findPullRequestsContainingCommit">;
} {
  return {
    "github:findPullRequestsContainingCommit": (worktreeId, oid) =>
      gitHub.findPullRequestsContainingCommit(worktreeId, oid),
  };
}
