import { hasDotGit } from "../../infra/git/repo.js";
import { toWorktreePath } from "../../worktree-identity.js";

// worktree の作業ツリーのルート。worktree が既に無ければ null。
export async function resolveWorktreeRoot(worktreeId: string): Promise<string | null> {
  const worktreePath = toWorktreePath(worktreeId);
  if (!worktreePath || !(await hasDotGit(worktreePath))) {
    return null;
  }
  return worktreePath;
}
