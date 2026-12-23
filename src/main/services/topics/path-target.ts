import path from "path";
import type { TopicPathTarget, TopicWorktree } from "../../../shared/topics.js";
import { statExisting } from "../../infra/fs.js";
import { expandHomePath } from "../../infra/path.js";

type PathKind = "file" | "directory";

async function statKind(absolutePath: string): Promise<PathKind | null> {
  const stats = await statExisting(absolutePath);
  return stats?.isFile() ? "file" : stats?.isDirectory() ? "directory" : null;
}

function isInside(rootPath: string, targetPath: string): boolean {
  const relative = path.relative(rootPath, targetPath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function toPosixRelative(rootPath: string, targetPath: string): string {
  return path.relative(rootPath, targetPath).split(path.sep).join("/");
}

// 絶対パスを含む worktree。入れ子になっていれば (main の下の .yuru/worktrees/x など) 深い方。
function findContainingWorktree(
  worktrees: readonly TopicWorktree[],
  absolutePath: string,
): TopicWorktree | null {
  let found: TopicWorktree | null = null;
  for (const worktree of worktrees) {
    if (
      isInside(worktree.worktreePath, absolutePath) &&
      (!found || worktree.worktreePath.length > found.worktreePath.length)
    ) {
      found = worktree;
    }
  }
  return found;
}

// 絶対パスの行き先。topic の worktree の中ならその worktree、外なら main の画面で外のファイルとして開く。
async function resolveAbsolute(
  worktrees: readonly TopicWorktree[],
  absolutePath: string,
): Promise<TopicPathTarget | null> {
  const kind = await statKind(absolutePath);
  if (!kind) {
    return null;
  }
  const worktree = findContainingWorktree(worktrees, absolutePath);
  if (!worktree) {
    return { kind, worktreeId: worktrees[0].worktreeId, path: absolutePath };
  }
  const relative = toPosixRelative(worktree.worktreePath, absolutePath);
  return { kind, worktreeId: worktree.worktreeId, path: relative === "" ? "." : relative };
}

// ターミナルのパスのリンクの行き先。worktrees は topic の worktree で、先頭が main。
// 相対パスは repo のルート基準。ルートから辿ると topic の別の worktree の中 (.yuru/worktrees/x/…)
// に入るなら、その worktree で開く。そうでない相対パスは、そのパスを持つ worktree が 1 つなら
// そこで開き、複数あればどれで開くかを選ばせる。
export async function resolveTopicPathTarget(
  worktrees: readonly TopicWorktree[],
  rawPath: string,
): Promise<TopicPathTarget | null> {
  if (worktrees.length === 0) {
    return null;
  }
  const expandedPath = expandHomePath(rawPath);
  if (path.isAbsolute(expandedPath)) {
    return resolveAbsolute(worktrees, path.resolve(expandedPath));
  }
  const main = worktrees[0];
  const fromRoot = path.resolve(main.worktreePath, expandedPath);
  const containing = findContainingWorktree(worktrees, fromRoot);
  if (containing && containing.worktreeId !== main.worktreeId) {
    return resolveAbsolute(worktrees, fromRoot);
  }
  const candidates = (
    await Promise.all(
      worktrees.map(async (worktree) => {
        const absolutePath = path.resolve(worktree.worktreePath, expandedPath);
        const kind = isInside(worktree.worktreePath, absolutePath)
          ? await statKind(absolutePath)
          : null;
        return kind ? { worktree, kind, absolutePath } : null;
      }),
    )
  ).filter((candidate) => candidate !== null);
  if (candidates.length === 0) {
    // repo の外を指す相対パス (../notes.md など) は、外のファイルとして開く。
    return isInside(main.worktreePath, fromRoot) ? null : resolveAbsolute(worktrees, fromRoot);
  }
  if (candidates.length === 1) {
    const [{ worktree, kind, absolutePath }] = candidates;
    const relative = toPosixRelative(worktree.worktreePath, absolutePath);
    return { kind, worktreeId: worktree.worktreeId, path: relative === "" ? "." : relative };
  }
  return {
    kind: "choose",
    path: toPosixRelative(main.worktreePath, fromRoot),
    worktreeIds: candidates.map((candidate) => candidate.worktree.worktreeId),
  };
}
