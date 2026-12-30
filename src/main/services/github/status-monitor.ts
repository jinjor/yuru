import {
  fetchGitHubItems,
  buildGitHubTargetKey,
  type FetchedGitHubItem,
  type GitHubTarget,
} from "./api.js";

const TICK_INTERVAL_MS = 10_000;

interface GitHubStatusMonitorOptions {
  listTargets(): Promise<readonly GitHubTarget[]>;
  onTickCompleted(changedKeys: ReadonlySet<string>): void;
  onTickFailed(error: unknown): void;
}

function buildItemSignature(item: FetchedGitHubItem | null): string {
  if (!item) {
    return "";
  }
  const { status } = item;
  return JSON.stringify([
    status.kind,
    status.number,
    status.state,
    status.kind === "pr" ? status.isApproved : null,
    status.url,
    item.title,
    item.headRefOid,
  ]);
}

function groupByRepoSlug(targets: readonly GitHubTarget[]): Map<string, GitHubTarget[]> {
  const seenKeys = new Set<string>();
  const grouped = new Map<string, GitHubTarget[]>();
  for (const target of targets) {
    const key = buildGitHubTargetKey(target);
    if (seenKeys.has(key)) {
      continue;
    }
    seenKeys.add(key);
    const repoSlug = target.repoSlug.toLowerCase();
    const group = grouped.get(repoSlug) ?? [];
    group.push(target);
    grouped.set(repoSlug, group);
  }
  return grouped;
}

export type GitHubStatusEntry =
  | { kind: "pending" }
  | { kind: "not-found" }
  | { kind: "found"; item: FetchedGitHubItem };

export class GitHubStatusMonitor {
  private readonly options: GitHubStatusMonitorOptions;
  private readonly cache = new Map<string, FetchedGitHubItem | null>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private refreshRequested = false;

  constructor(options: GitHubStatusMonitorOptions) {
    this.options = options;
  }

  start(): void {
    if (this.timer) {
      return;
    }
    this.timer = setInterval(() => {
      void this.tick();
    }, TICK_INTERVAL_MS);
    void this.tick();
  }

  stop(): void {
    if (!this.timer) {
      return;
    }
    clearInterval(this.timer);
    this.timer = null;
  }

  refresh(): void {
    if (!this.timer) {
      return;
    }
    if (this.ticking) {
      this.refreshRequested = true;
      return;
    }
    void this.tick();
  }

  get(target: GitHubTarget): GitHubStatusEntry {
    const key = buildGitHubTargetKey(target);
    if (!this.cache.has(key)) {
      return { kind: "pending" };
    }
    const item = this.cache.get(key) ?? null;
    return item === null ? { kind: "not-found" } : { kind: "found", item };
  }

  private async tick(): Promise<void> {
    if (this.ticking) {
      return;
    }
    this.ticking = true;
    const timer = this.timer;
    try {
      const targets = await this.options.listTargets();
      if (this.timer !== timer) {
        return;
      }
      this.forgetUnwatched(targets);

      const fetched = await fetchGitHubItems(groupByRepoSlug(targets));
      if (this.timer !== timer) {
        return;
      }
      this.options.onTickCompleted(fetched ? this.store(fetched.items) : new Set());
      if (fetched?.partialGitHubApiError) {
        this.options.onTickFailed(fetched.partialGitHubApiError);
      }
    } catch (error) {
      this.options.onTickFailed(error);
    } finally {
      this.ticking = false;
      const rerun = this.refreshRequested && this.timer === timer;
      this.refreshRequested = false;
      if (rerun) {
        void this.tick();
      }
    }
  }

  private forgetUnwatched(targets: readonly GitHubTarget[]): void {
    const watchedKeys = new Set(targets.map(buildGitHubTargetKey));
    for (const key of this.cache.keys()) {
      if (!watchedKeys.has(key)) {
        this.cache.delete(key);
      }
    }
  }

  private store(fetched: ReadonlyMap<string, FetchedGitHubItem | null>): Set<string> {
    const changedKeys = new Set<string>();
    for (const [key, item] of fetched) {
      const cached = this.cache.get(key);
      if (cached === undefined || buildItemSignature(cached) !== buildItemSignature(item)) {
        changedKeys.add(key);
      }
      this.cache.set(key, item);
    }
    return changedKeys;
  }
}
