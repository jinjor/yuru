import type { IpcHandler } from "../../../shared/ipc.js";
import type { Errors } from "../errors/index.js";
import { findPullRequestsContainingCommit } from "./api.js";

export function githubHandlers(features: { errors: Errors }): {
  "github:findPullRequestsContainingCommit": IpcHandler<"github:findPullRequestsContainingCommit">;
} {
  return {
    "github:findPullRequestsContainingCommit": (worktreeId, oid) =>
      findPullRequestsContainingCommit(worktreeId, oid, features.errors),
  };
}
