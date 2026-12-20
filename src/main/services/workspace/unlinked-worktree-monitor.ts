import path from "path";
import type { AgentId } from "../../../shared/agents.js";
import type { RepoListItem, WorktreeListItem } from "../../../shared/worktrees.js";
import type { StoredTopic } from "./store.js";
import { listUnlinkedWorktrees } from "./topic-worktrees.js";

// 新しく見つけた worktree を、どの topic にも紐づいていないと判断するまでの猶予。yuru CLI で
// 作った worktree は作成の直後に紐づくが、その前に一覧の読み直しが走ることがある。
const UNLINKED_WORKTREE_GRACE_MS = 3_000;

interface RelatedSession {
  provider: AgentId;
  agentSessionId: string;
}

interface UnlinkedWorktreeSources {
  loadTopics(): StoredTopic[];
  // topic の session が作った worktree として紐づける。
  linkCreatedWorktree(topicId: string, worktreePath: string): void;
  // worktree ごとの、それに触れた agent の session。関係が強い順。
  findRelatedSessions(worktreePaths: string[]): Promise<Map<string, RelatedSession[]>>;
  recordUnlinked(worktree: WorktreeListItem): void;
  recordFailure(error: unknown): void;
}

function findTopicIdForSessions(
  topics: readonly StoredTopic[],
  sessions: readonly RelatedSession[],
): string | null {
  for (const session of sessions) {
    const topic = topics.find((entry) =>
      entry.sessions.some(
        (stored) =>
          stored.provider === session.provider && stored.agentSessionId === session.agentSessionId,
      ),
    );
    if (topic) {
      return topic.id;
    }
  }
  return null;
}

// どの topic にも紐づかない main 以外の worktree を見張る。Yuru が動いている間に増えた worktree は、
// topic の session が git で直接作ったものかもしれないので、agent の記録から作った session を探して
// その topic に紐づける。見つからなければ、起動時からあったものと同じく Errors に知らせる。
export class UnlinkedWorktreeMonitor {
  private readonly sources: UnlinkedWorktreeSources;
  // 最初の一覧を見たか。起動時からあった worktree は、session が作ったかを推し量らずに知らせる。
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
      void this.attribute(fresh);
    }, UNLINKED_WORKTREE_GRACE_MS);
  }

  private async attribute(worktrees: readonly WorktreeListItem[]): Promise<void> {
    const linkedPaths = new Set(
      this.sources
        .loadTopics()
        .flatMap((topic) => topic.worktrees.map((worktree) => worktree.worktreePath)),
    );
    const stillUnlinked = worktrees.filter(
      (worktree) => !linkedPaths.has(path.resolve(worktree.worktreePath)),
    );
    let related = new Map<string, RelatedSession[]>();
    if (stillUnlinked.length > 0) {
      try {
        related = await this.sources.findRelatedSessions(
          stillUnlinked.map((worktree) => path.resolve(worktree.worktreePath)),
        );
      } catch (error) {
        this.sources.recordFailure(error);
      }
    }
    const topics = this.sources.loadTopics();
    for (const worktree of worktrees) {
      this.pendingPaths.delete(path.resolve(worktree.worktreePath));
    }
    for (const worktree of stillUnlinked) {
      const worktreePath = path.resolve(worktree.worktreePath);
      const topicId = findTopicIdForSessions(topics, related.get(worktreePath) ?? []);
      if (topicId) {
        this.sources.linkCreatedWorktree(topicId, worktreePath);
      } else {
        this.notify(worktree);
      }
    }
  }

  private notify(worktree: WorktreeListItem): void {
    this.notifiedPaths.add(path.resolve(worktree.worktreePath));
    this.sources.recordUnlinked(worktree);
  }
}
