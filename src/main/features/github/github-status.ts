import type { Bookmark } from "../../../shared/bookmarks.js";
import type { CommitPullRequest, GitHubPullRequest } from "../../../shared/github.js";
import type { Result } from "../../../shared/ipc.js";
import { toAppError } from "../../errors/app-error.js";
import { recordAppWarning } from "../../errors/center.js";
import { ok } from "../../errors/result.js";
import { listWorktrees, type WorktreeInfo } from "../../infra/git/worktree.js";
import { findRepoByWorktreeId } from "../../repos/find-repo.js";
import { loadRepos } from "../../repos/metadata.js";
import { toWorktreeId, toWorktreePathKey } from "../../worktree-identity.js";
import {
  fetchCommitPullRequests,
  fetchGitHubItems,
  getGitHubRepoSlug,
  gitHubTargetKey,
  parseGitHubItemUrl,
  toVisiblePullRequest,
  type FetchedGitHubItem,
  type GitHubTarget,
} from "./api.js";
import { GitHubStatusMonitor } from "./status-monitor.js";

export interface GitHubStatusDependencies {
  // worktree のパスごとのブックマーク。
  loadBookmarks(): Map<string, Bookmark[]>;
  // GitHub 側で変わった Issue / PR の title を、ブックマークに書き戻す。
  updateBookmarkTitles(updates: readonly BookmarkTitleUpdate[]): void;
  // worktree の PR バッジが変わった。
  pullRequestChanged(worktreeId: string): void;
  // worktree のブックマークした Issue / PR の状態が変わった。
  bookmarksChanged(worktreeId: string): void;
}

interface BookmarkTargetRef {
  url: string;
  title: string;
  target: GitHubTarget;
}

interface BranchTarget {
  target: GitHubTarget;
  // その worktree の head。この branch の PR かどうかの判定に使う。
  headSha: string;
}

interface WorktreeTargets {
  worktreeId: string;
  worktreePath: string;
  // その worktree の branch の最新 PR。detached や GitHub リポジトリでない場合、
  // および repo 直下 (PR バッジを出さない) は null。
  branch: BranchTarget | null;
  bookmarks: readonly BookmarkTargetRef[];
}

interface BookmarkTitleUpdate {
  worktreePath: string;
  url: string;
  title: string;
}

interface GitHubStatusUpdates {
  // PR バッジが変わった worktree。値そのものは pullRequestByWorktreeId が持つ。
  pullRequestWorktreeIds: string[];
  bookmarkTitles: BookmarkTitleUpdate[];
  bookmarkWorktreeIds: string[];
}

function samePullRequest(a: GitHubPullRequest | null, b: GitHubPullRequest | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.number === b.number && a.state === b.state && a.isApproved === b.isApproved && a.url === b.url
  );
}

// worktree の PR バッジとブックマークした Issue / PR の状態。同じ監視対象の集合として、
// 1 つのポーリングでまとめて最新に保つ。
export class GitHubStatus {
  private readonly gitHubStatusMonitor: GitHubStatusMonitor;
  // 直前の tick で集めた「worktree と監視対象の対応」。listTargets が埋め、toUpdates が読む。
  private worktrees: readonly WorktreeTargets[] = [];
  // ポーリングが最後に確定させた worktree ごとの PR バッジ。表示状態を返す時に読み、
  // 変わった分だけを知らせるためにも使う。
  private readonly pullRequestByWorktreeId = new Map<string, GitHubPullRequest | null>();

  private readonly dependencies: GitHubStatusDependencies;

  constructor(dependencies: GitHubStatusDependencies) {
    this.dependencies = dependencies;
    this.gitHubStatusMonitor = new GitHubStatusMonitor({
      listTargets: () => this.listTargets(),
      fetchItems: fetchGitHubItems,
      tickCompleted: (changedKeys) => this.applyChanges(changedKeys),
    });
  }

  // ポーリングは Yuru のウィンドウがフォーカスされている間だけ動かす。
  start(): void {
    this.gitHubStatusMonitor.start();
  }

  stop(): void {
    this.gitHubStatusMonitor.stop();
  }

  getItem(target: GitHubTarget): FetchedGitHubItem | null | undefined {
    return this.gitHubStatusMonitor.get(target);
  }

  refresh(): void {
    this.gitHubStatusMonitor.refresh();
  }

  getPullRequest(worktreeId: string): GitHubPullRequest | null {
    return this.pullRequestByWorktreeId.get(worktreeId) ?? null;
  }

  // blame のカードに出す、その commit を含む PR。
  async commitPullRequests(
    worktreeId: string,
    oid: string,
  ): Promise<Result<CommitPullRequest[] | null>> {
    const repo = findRepoByWorktreeId(worktreeId);
    const repoSlug = repo ? await getGitHubRepoSlug(repo.repoPath) : null;
    if (!repoSlug) {
      return ok(null);
    }
    return ok(await fetchCommitPullRequests(repoSlug, oid));
  }

  // GitHub に聞くべき対象を集める。同時に、どの worktree のどの branch /
  // ブックマークがどの対象に対応するかの表を this.worktrees に残す。
  private async listTargets(): Promise<GitHubTarget[]> {
    const bookmarksByWorktreePath = this.dependencies.loadBookmarks();
    const worktrees: WorktreeTargets[] = [];
    const targets: GitHubTarget[] = [];

    const addWorktree = (repoId: string, worktreePath: string, branch: BranchTarget | null) => {
      const bookmarks = (
        bookmarksByWorktreePath.get(toWorktreePathKey(worktreePath)) ?? []
      ).flatMap((bookmark): BookmarkTargetRef[] => {
        const target = parseGitHubItemUrl(bookmark.url);
        return target ? [{ url: bookmark.url, title: bookmark.title, target }] : [];
      });
      worktrees.push({
        worktreeId: toWorktreeId(repoId, worktreePath),
        worktreePath,
        branch,
        bookmarks,
      });
      if (branch) {
        targets.push(branch.target);
      }
      for (const bookmark of bookmarks) {
        targets.push(bookmark.target);
      }
    };

    for (const repo of loadRepos()) {
      // listWorktrees は repo 直下 (main worktree) を返さないので自分で足す。repo 一覧は
      // main worktree に PR バッジを出さないため、branch は見ずブックマークだけを集める。
      addWorktree(repo.id, repo.repoPath, null);

      let repoWorktrees: readonly WorktreeInfo[];
      try {
        repoWorktrees = await listWorktrees(repo.repoPath);
      } catch (error) {
        // ある repo が読めなくても他の repo の取得は続ける。
        recordAppWarning(toAppError(error, { command: "git" }));
        continue;
      }
      const repoSlug = await getGitHubRepoSlug(repo.repoPath);

      for (const worktree of repoWorktrees) {
        const branch: BranchTarget | null =
          repoSlug && worktree.branch
            ? {
                target: { kind: "branch", repoSlug, branch: worktree.branch },
                headSha: worktree.headSha,
              }
            : null;
        addWorktree(repo.id, worktree.path, branch);
      }
    }

    this.worktrees = worktrees;
    const worktreeIds = new Set(worktrees.map((worktree) => worktree.worktreeId));
    for (const worktreeId of this.pullRequestByWorktreeId.keys()) {
      if (!worktreeIds.has(worktreeId)) {
        this.pullRequestByWorktreeId.delete(worktreeId);
      }
    }
    return targets;
  }

  // 変わった Issue / PR を worktree 単位の更新に翻訳して知らせる。
  // GitHub の title はブックマークにも書き戻す (GitHub 側のリネームに追従するため)。
  private applyChanges(changedKeys: ReadonlySet<string>): void {
    const updates = this.toUpdates(changedKeys);
    try {
      this.dependencies.updateBookmarkTitles(updates.bookmarkTitles);
    } catch (error) {
      // bookmarks.json が読めなくても、ステータスの通知までは止めない。
      recordAppWarning(toAppError(error));
    }
    for (const worktreeId of updates.pullRequestWorktreeIds) {
      this.dependencies.pullRequestChanged(worktreeId);
    }
    for (const worktreeId of updates.bookmarkWorktreeIds) {
      this.dependencies.bookmarksChanged(worktreeId);
    }
  }

  // 直前に集めた対応表を読むだけ。GitHub にも git にも行かない。
  private toUpdates(changedKeys: ReadonlySet<string>): GitHubStatusUpdates {
    const updates: GitHubStatusUpdates = {
      pullRequestWorktreeIds: [],
      bookmarkTitles: [],
      bookmarkWorktreeIds: [],
    };

    for (const worktree of this.worktrees) {
      // PR バッジは GitHub 側が同じでも、ローカルで commit して head が動くと
      // 見え方が変わる (merged PR が「この branch の PR」でなくなるなど)。なので
      // changedKeys ではなく、毎回可視性を計算し直して知らせ済みの値と比べる。
      if (worktree.branch) {
        const fetched = this.gitHubStatusMonitor.get(worktree.branch.target);
        // undefined は「まだ取れていない」。分からないものでバッジを消さない。
        if (fetched !== undefined) {
          const pullRequest = toVisiblePullRequest(fetched, worktree.branch.headSha);
          const known = this.pullRequestByWorktreeId;
          if (
            !known.has(worktree.worktreeId) ||
            !samePullRequest(known.get(worktree.worktreeId) ?? null, pullRequest)
          ) {
            known.set(worktree.worktreeId, pullRequest);
            updates.pullRequestWorktreeIds.push(worktree.worktreeId);
          }
        }
      }

      let bookmarksChanged = false;
      for (const bookmark of worktree.bookmarks) {
        if (!changedKeys.has(gitHubTargetKey(bookmark.target))) {
          continue;
        }
        bookmarksChanged = true;
        // GitHub の Issue / PR の title は GitHub が正。リネームにも追従する。
        const item = this.gitHubStatusMonitor.get(bookmark.target);
        if (item && item.title !== bookmark.title) {
          updates.bookmarkTitles.push({
            worktreePath: worktree.worktreePath,
            url: bookmark.url,
            title: item.title,
          });
        }
      }
      if (bookmarksChanged) {
        updates.bookmarkWorktreeIds.push(worktree.worktreeId);
      }
    }

    return updates;
  }
}
