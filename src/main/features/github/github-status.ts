import type { GitHubItem, GitHubPullRequest } from "../../../shared/github.js";
import { fetchGitHubItems, gitHubTargetKey, toBranchPullRequest } from "./api.js";
import { GitHubStatusMonitor } from "./status-monitor.js";
import type { Errors } from "../errors/index.js";

// 巡回を頼む単位。branch は「その branch の最新 PR」、number は「その番号の Issue か PR」。
// どちらも 1 回の問い合わせにまとめて取る。
export type GitHubTarget =
  | { kind: "branch"; repoSlug: string; branch: string }
  | { kind: "number"; repoSlug: string; number: number };

// GitHub から取れた 1 件。status は renderer にそのまま渡す分で、残りは main だけが使う。
export interface FetchedGitHubItem {
  status: GitHubItem;
  title: string;
  // PR の head コミット。その branch の PR かどうかの判定に使う。
  // issue は null。
  headRefOid: string | null;
}

// 巡回を頼んだもの。setTargets で巡回する対象を差し替え、dispose で頼むのをやめる。
export interface GitHubSubscription {
  setTargets(targets: readonly GitHubTarget[]): void;
  dispose(): void;
}

interface Subscriber {
  intervalMs: number;
  targets: readonly GitHubTarget[];
  changed(targets: GitHubTarget[]): void;
}

// 頼まれた GitHub の Issue / PR を巡回し、手元の値を最新に保つ。値が変わったら、その対象を
// 頼んだものに知らせる。誰が何のために頼んだかは知らない。
export class GitHubStatus {
  private readonly subscribers = new Set<Subscriber>();
  private readonly gitHubStatusMonitor: GitHubStatusMonitor;

  constructor(
    features: { errors: Errors },
    fetchItems: typeof fetchGitHubItems = fetchGitHubItems,
  ) {
    this.gitHubStatusMonitor = new GitHubStatusMonitor({
      listTargets: async () => [...this.subscribers].flatMap((subscriber) => subscriber.targets),
      fetchItems: (targetsByRepoSlug) => fetchItems(targetsByRepoSlug, features.errors),
      tickCompleted: (changedKeys) => {
        this.notifyChanged(changedKeys);
      },
      errors: features.errors,
    });
  }

  // targets を intervalMs ごとに巡回し、値が変わった対象を changed で知らせる。間隔の違う
  // 頼みがあれば、いちばん短い間隔で全部を巡回する (何件でも 1 回の問い合わせで済む)。
  subscribe(intervalMs: number, changed: (targets: GitHubTarget[]) => void): GitHubSubscription {
    const subscriber: Subscriber = { intervalMs, targets: [], changed };
    this.subscribers.add(subscriber);
    this.updateInterval();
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
        this.updateInterval();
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
    return toBranchPullRequest(this.get({ kind: "branch", repoSlug, branch }) ?? null, headSha);
  }

  private updateInterval(): void {
    const intervals = [...this.subscribers].map((subscriber) => subscriber.intervalMs);
    if (intervals.length > 0) {
      this.gitHubStatusMonitor.setIntervalMs(Math.min(...intervals));
    }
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
