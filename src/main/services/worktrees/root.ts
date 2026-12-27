import { hasDotGit } from "../../infra/git/repo.js";
import { extractWorktreePath } from "./worktree-identity.js";

export async function resolveWorktreeRoot(worktreeId: string): Promise<string | null> {
  const worktreePath = extractWorktreePath(worktreeId);
  if (!worktreePath || !(await hasDotGit(worktreePath))) {
    return null;
  }
  return worktreePath;
}
