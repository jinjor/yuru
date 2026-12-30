import type { GitHubPullRequest } from "../../../shared/github.js";
import { buildGitHubTargetKey, selectBranchPullRequest, type GitHubTarget } from "./api.js";
import { GitHubStatusMonitor, type GitHubStatusEntry } from "./status-monitor.js";

export interface GitHubSubscription {
  setTargets(targets: readonly GitHubTarget[]): void;
  dispose(): void;
}

interface Subscriber {
  targets: readonly GitHubTarget[];
  onChanged(targets: GitHubTarget[]): void;
}

export class GitHubStatus {
  private readonly subscribers = new Set<Subscriber>();
  private readonly gitHubStatusMonitor: GitHubStatusMonitor;

  constructor(events: { onFailed(error: unknown): void }) {
    this.gitHubStatusMonitor = new GitHubStatusMonitor({
      listTargets: async () => [...this.subscribers].flatMap((subscriber) => subscriber.targets),
      onTickCompleted: (changedKeys) => {
        this.notifyChanged(changedKeys);
      },
      onTickFailed: (error) => {
        events.onFailed(error);
      },
    });
  }

  subscribe(onChanged: (targets: GitHubTarget[]) => void): GitHubSubscription {
    const subscriber: Subscriber = { targets: [], onChanged };
    this.subscribers.add(subscriber);
    return {
      setTargets: (targets) => {
        subscriber.targets = targets;
        if (targets.some((target) => this.gitHubStatusMonitor.get(target).kind === "pending")) {
          this.gitHubStatusMonitor.refresh();
        }
      },
      dispose: () => {
        this.subscribers.delete(subscriber);
      },
    };
  }

  start(): void {
    this.gitHubStatusMonitor.start();
  }

  stop(): void {
    this.gitHubStatusMonitor.stop();
  }

  get(target: GitHubTarget): GitHubStatusEntry {
    return this.gitHubStatusMonitor.get(target);
  }

  getPullRequest(repoSlug: string, branch: string, headSha: string): GitHubPullRequest | null {
    const entry = this.gitHubStatusMonitor.get({ kind: "branch", repoSlug, branch });
    return selectBranchPullRequest(entry.kind === "found" ? entry.item : null, headSha);
  }

  private notifyChanged(changedKeys: ReadonlySet<string>): void {
    for (const subscriber of this.subscribers) {
      const changed = subscriber.targets.filter((target) =>
        changedKeys.has(buildGitHubTargetKey(target)),
      );
      if (changed.length > 0) {
        subscriber.onChanged(changed);
      }
    }
  }
}
