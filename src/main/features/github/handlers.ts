import type { CommandHandler } from "../../../shared/ipc.js";
import type { Errors } from "../errors/index.js";
import { findPullRequestsContainingCommit } from "./api.js";

export function githubHandlers(features: { errors: Errors }): {
  "github:findPullRequestsContainingCommit": CommandHandler<"github:findPullRequestsContainingCommit">;
} {
  return {
    "github:findPullRequestsContainingCommit": (worktreeId, oid) =>
      findPullRequestsContainingCommit(worktreeId, oid, features.errors),
  };
}
