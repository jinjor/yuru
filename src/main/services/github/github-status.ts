import type { GitHubPullRequest } from "../../../shared/github.js";
import {
  gitHubTargetKey,
  toBranchPullRequest,
  type FetchedGitHubItem,
  type GitHubTarget,
} from "./api.js";
import { GitHubStatusMonitor } from "./status-monitor.js";

// 巡回を頼んだもの。setTargets で巡回する対象を差し替え、dispose で頼むのをやめる。
export interface GitHubSubscription {
  setTargets(targets: readonly GitHubTarget[]): void;
  dispose(): void;
}

interface Subscriber {
  targets: readonly GitHubTarget[];
  changed(targets: GitHubTarget[]): void;
}

// 頼まれた GitHub の Issue / PR を巡回し、手元の値を最新に保つ。値が変わったら、その対象を
// 頼んだものに知らせる。誰が何のために頼んだかは知らない。
export class GitHubStatus {
  private readonly subscribers = new Set<Subscriber>();
  private readonly gitHubStatusMonitor: GitHubStatusMonitor;

  // onFailed は、巡回の中で失敗があったときに呼ぶ。取れた分は反映してある。
  constructor(events: { onFailed(error: unknown): void }) {
    this.gitHubStatusMonitor = new GitHubStatusMonitor({
      listTargets: async () => [...this.subscribers].flatMap((subscriber) => subscriber.targets),
      tickCompleted: (changedKeys) => {
        this.notifyChanged(changedKeys);
      },
      onTickFailed: (error) => {
        events.onFailed(error);
      },
    });
  }

  // targets を定期的に巡回し、値が変わった対象を changed で知らせる。
  subscribe(changed: (targets: GitHubTarget[]) => void): GitHubSubscription {
    const subscriber: Subscriber = { targets: [], changed };
    this.subscribers.add(subscriber);
    return {
      setTargets: (targets) => {
        subscriber.targets = targets;
        // まだ取っていない対象は、次の巡回を待たずに取りに行く。
        if (targets.some((target) => this.gitHubStatusMonitor.get(target) === undefined)) {
          this.gitHubStatusMonitor.refresh();
        }
      },
      dispose: () => {
        this.subscribers.delete(subscriber);
      },
    };
  }

  // 巡回は Yuru のウィンドウが使われている間だけ動かす。
  start(): void {
    this.gitHubStatusMonitor.start();
  }

  stop(): void {
    this.gitHubStatusMonitor.stop();
  }

  // 最後に取れた値。undefined は「まだ取っていない」、null は「その対象が無い」。
  get(target: GitHubTarget): FetchedGitHubItem | null | undefined {
    return this.gitHubStatusMonitor.get(target);
  }

  // その branch の、その head での PR。まだ取っていなければ null。
  getPullRequest(repoSlug: string, branch: string, headSha: string): GitHubPullRequest | null {
    return toBranchPullRequest(
      this.gitHubStatusMonitor.get({ kind: "branch", repoSlug, branch }) ?? null,
      headSha,
    );
  }

  private notifyChanged(changedKeys: ReadonlySet<string>): void {
    for (const subscriber of this.subscribers) {
      const changed = subscriber.targets.filter((target) =>
        changedKeys.has(gitHubTargetKey(target)),
      );
      if (changed.length > 0) {
        subscriber.changed(changed);
      }
    }
  }
}
