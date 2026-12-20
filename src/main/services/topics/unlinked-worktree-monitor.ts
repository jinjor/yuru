import path from "path";
import type { RepoListItem, WorktreeListItem } from "../../../shared/worktrees.js";
import type { StoredTopic } from "./store.js";
import { listUnlinkedWorktrees } from "./topic-worktrees.js";

// 新しく見つけた worktree を、どの topic にも紐づいていないと知らせるまでの猶予。topic の session
// が作った worktree は作成を知った時点で紐づくが、その前に一覧の読み直しが走ることがある。
const UNLINKED_WORKTREE_GRACE_MS = 3_000;

interface UnlinkedWorktreeSources {
  loadTopics(): StoredTopic[];
  recordUnlinked(worktree: WorktreeListItem): void;
}

// どの topic にも紐づかない main 以外の worktree を知らせる。起動時からあった worktree はすぐに、
// Yuru が動いている間に増えた worktree は、猶予の間に紐づかなければ知らせる。
export class UnlinkedWorktreeMonitor {
  private readonly sources: UnlinkedWorktreeSources;
  // 最初の一覧を見たか。
  private baselineTaken = false;
  // 知らせた worktree。紐づくか消えるまで、同じ worktree を知らせ直さない。
  private readonly notifiedPaths = new Set<string>();
  // 猶予の間の worktree。
  private readonly pendingPaths = new Set<string>();

  constructor(sources: UnlinkedWorktreeSources) {
    this.sources = sources;
  }

  observeRepoList(repoList: readonly RepoListItem[]): void {
    const unlinked = listUnlinkedWorktrees(this.sources.loadTopics(), repoList);
    const unlinkedPaths = new Set(unlinked.map((worktree) => path.resolve(worktree.worktreePath)));
    for (const notifiedPath of this.notifiedPaths) {
      if (!unlinkedPaths.has(notifiedPath)) {
        this.notifiedPaths.delete(notifiedPath);
      }
    }
    const fresh = unlinked.filter((worktree) => {
      const key = path.resolve(worktree.worktreePath);
      return !this.notifiedPaths.has(key) && !this.pendingPaths.has(key);
    });
    if (!this.baselineTaken) {
      this.baselineTaken = true;
      for (const worktree of fresh) {
        this.notify(worktree);
      }
      return;
    }
    if (fresh.length === 0) {
      return;
    }
    for (const worktree of fresh) {
      this.pendingPaths.add(path.resolve(worktree.worktreePath));
    }
    setTimeout(() => {
      this.notifyStillUnlinked(fresh);
    }, UNLINKED_WORKTREE_GRACE_MS);
  }

  private notifyStillUnlinked(worktrees: readonly WorktreeListItem[]): void {
    const linkedPaths = new Set(
      this.sources
        .loadTopics()
        .flatMap((topic) => topic.worktrees.map((worktree) => worktree.worktreePath)),
    );
    for (const worktree of worktrees) {
      const key = path.resolve(worktree.worktreePath);
      this.pendingPaths.delete(key);
      if (!linkedPaths.has(key)) {
        this.notify(worktree);
      }
    }
  }

  private notify(worktree: WorktreeListItem): void {
    this.notifiedPaths.add(path.resolve(worktree.worktreePath));
    this.sources.recordUnlinked(worktree);
  }
}
