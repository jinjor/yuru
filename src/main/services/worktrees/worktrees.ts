import fs from "fs";
import path from "path";
import type { Repos } from "../repos/index.js";
import { loadRepoList } from "./repo-list.js";
import { WorktreeWatcher } from "./watcher.js";
import { toWorktreeId } from "../../worktree-identity.js";
import { getCurrentBranch, getHeadSha, isSupportedGitRepo } from "../../infra/git/repo.js";
import {
  branchExists,
  createWorktree,
  createWorktreeFromOriginBranch,
  fetchOriginBranch,
  isWorktreeDirty,
  hasInitializedSubmodules,
  listWorktrees,
  removeWorktree as removeGitWorktree,
  removeWorktreeForce as removeGitWorktreeForce,
  unlockWorktree as unlockGitWorktree,
} from "../../infra/git/worktree.js";
import { hasLiveProcessInWorktree, listLiveProcessesInWorktree } from "./process-check.js";
import { resolveWorktreeRoot } from "./root.js";
import type { GitHub, GitHubStatus, GitHubSubscription, GitHubTarget } from "../github/index.js";
import type { GitHubPullRequest } from "../../../shared/github.js";
import type {
  CreatedTaskWorktree,
  RepoListItem,
  WorktreeListItem,
  WorktreeProcessRef,
  WorktreeRemovalPreparationOutcome,
} from "../../../shared/worktrees.js";
import type { Result } from "../../../shared/result.js";
import { isErrnoException } from "../../infra/errno.js";
import { saveTaskWorktreeOrder } from "./worktree-order.js";
import { fail, ok } from "../../result.js";
import type { AppError, Errors } from "../errors/index.js";

const WORKTREE_PROCESS_TERMINATION_GRACE_MS = 2000;
const WORKTREE_PROCESS_POLL_INTERVAL_MS = 100;
// 一覧を読み直す間隔。branch の切り替えや commit は Git の外で起きるので、決まった間隔で
// 読み直して気づく。branch の PR を GitHub に巡回してもらう間隔も同じにする。
const REPO_LIST_REFRESH_INTERVAL_MS = 10_000;

function resolveTaskWorktreePath(repoPath: string, branchName: string): string {
  return path.join(repoPath, ".yuru", "worktrees", branchName.replace(/\//g, "-"));
}

// task worktree の branch の PR。repo 直下 (main worktree) の PR は扱わないので頼まない。
function branchTarget(repo: RepoListItem, worktree: WorktreeListItem): GitHubTarget | null {
  return repo.githubRepoSlug && worktree.branch
    ? { kind: "branch", repoSlug: repo.githubRepoSlug, branch: worktree.branch }
    : null;
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

interface WorktreesDependencies {
  // repo と worktree の一覧が変わったことを画面に知らせる。読み直した一覧を送り終えてから
  // 解決する。renderer から頼まれた操作は、これを待ってから返す。
  notifyRepoListChanged(): Promise<void>;
  // worktree の PR が変わった。
  pullRequestChanged(worktreeId: string): void;
}

// worktree に結びつくものを持つ service が、その worktree の削除について受ける知らせ。
interface WorktreeRemovalListener {
  // 削除できるかを確かめる前に呼ぶ。worktree の中で動かしているプロセスを止める。
  stopProcesses?: (worktreePath: string) => Promise<void>;
  // 削除し終えた。消えたパスを指したまま残さないよう、結びつく監視・検索・記録を片付ける。
  onRemoved?: (worktreeId: string, worktreePath: string) => void;
}

// repo と worktree の一覧・作成・削除・並び替え。
export class Worktrees {
  private readonly dependencies: WorktreesDependencies;
  private readonly gitHubStatus: GitHubStatus;
  private readonly repos: Repos;
  private readonly gitHub: GitHub;
  private readonly errors: Errors;
  // 最後に読み直した一覧。GitHub に頼む branch と、その branch の今の head をここから引く。
  // まだ読んでいなければ null。
  private repoList: RepoListItem[] | null = null;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  // Yuru の外での worktree の増減の監視。始める前と止めた後は null。
  private worktreeWatcher: WorktreeWatcher | null = null;
  private refreshing = false;
  private readonly branchPullRequests: GitHubSubscription;
  private readonly removalListeners: WorktreeRemovalListener[] = [];

  constructor(
    dependencies: WorktreesDependencies,
    services: { repos: Repos; gitHub: GitHub; gitHubStatus: GitHubStatus; errors: Errors },
  ) {
    this.dependencies = dependencies;
    this.errors = services.errors;
    this.repos = services.repos;
    this.gitHub = services.gitHub;
    this.gitHubStatus = services.gitHubStatus;
    this.branchPullRequests = this.gitHubStatus.subscribe(
      REPO_LIST_REFRESH_INTERVAL_MS,
      (targets) => {
        this.pullRequestsChanged(targets);
      },
    );
  }

  // worktree の削除の知らせを受ける。worktree に結びつくものを持つ service が、作られたときに頼む。
  addRemovalListener(listener: WorktreeRemovalListener): void {
    this.removalListeners.push(listener);
  }

  // 一覧を決まった間隔で読み直す。画面が使われている間だけ動かす。
  // worktree の作業ツリーのルート。worktree が既に無ければ null。
  resolveRoot(worktreeId: string): Promise<string | null> {
    return resolveWorktreeRoot(worktreeId);
  }

  startRefreshing(): void {
    if (this.refreshTimer) {
      return;
    }
    this.refreshTimer = setInterval(() => {
      void this.refreshRepoList();
    }, REPO_LIST_REFRESH_INTERVAL_MS);
    void this.refreshRepoList();
  }

  stopRefreshing(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  // ターミナルの git worktree add など、Yuru の外で worktree が増減したら画面に知らせる。
  startWatching(): void {
    if (this.worktreeWatcher) {
      return;
    }
    this.worktreeWatcher = new WorktreeWatcher();
    this.worktreeWatcher.onChange(() => {
      this.watchRepos();
      void this.dependencies.notifyRepoListChanged();
    });
    this.watchRepos();
  }

  stopWatching(): void {
    this.worktreeWatcher?.stop();
    this.worktreeWatcher = null;
  }

  // 監視する repo を、登録されている repo にそろえる。.git/worktrees は repo で最初の
  // worktree を作るまでないので、それまでは見張れない。worktree を作った時と一覧を読み直す
  // 時にそろえ直し、Yuru の外で最初の worktree ができた repo も見張り始める。
  private watchRepos(): void {
    this.worktreeWatcher?.setRepos(this.repos.list().map((repo) => repo.repoPath));
  }

  // worktree の branch の PR。
  getPullRequest(worktreeId: string): GitHubPullRequest | null {
    for (const repo of this.repoList ?? []) {
      const worktree = repo.taskWorktrees.find((item) => item.worktreeId === worktreeId);
      if (!worktree) {
        continue;
      }
      return repo.githubRepoSlug && worktree.branch && worktree.headSha
        ? this.gitHubStatus.getPullRequest(repo.githubRepoSlug, worktree.branch, worktree.headSha)
        : null;
    }
    return null;
  }

  async listRepos() {
    return loadRepoList(this.repos.list(), (repoPath) => this.gitHub.getRepoSlug(repoPath));
  }

  // 一覧を読み直し、GitHub に頼む branch をそろえる。前に読んだ一覧と違えば画面に知らせ、
  // branch か head が動いた worktree には、PR も変わったと知らせる。
  private async refreshRepoList(): Promise<void> {
    if (this.refreshing) {
      return;
    }
    this.refreshing = true;
    let repoList: RepoListItem[];
    try {
      repoList = await this.listRepos();
    } catch (error) {
      // ある回の読み直しに失敗しても、次の回でやり直す。
      this.errors.recordAppWarning(this.errors.toAppError(error, { command: "git" }));
      return;
    } finally {
      this.refreshing = false;
    }
    this.watchRepos();
    const previous = this.repoList;
    this.repoList = repoList;
    this.branchPullRequests.setTargets(
      repoList.flatMap((repo) =>
        repo.taskWorktrees.flatMap((worktree) => branchTarget(repo, worktree) ?? []),
      ),
    );
    if (!previous || JSON.stringify(previous) === JSON.stringify(repoList)) {
      return;
    }
    void this.dependencies.notifyRepoListChanged();
    const toHeadKey = (worktree: WorktreeListItem) => `${worktree.branch}\0${worktree.headSha}`;
    const previousHeads = new Map(
      previous
        .flatMap((repo) => repo.taskWorktrees)
        .map((worktree) => [worktree.worktreeId, toHeadKey(worktree)]),
    );
    for (const worktree of repoList.flatMap((repo) => repo.taskWorktrees)) {
      if (previousHeads.get(worktree.worktreeId) !== toHeadKey(worktree)) {
        this.dependencies.pullRequestChanged(worktree.worktreeId);
      }
    }
  }

  private pullRequestsChanged(targets: readonly GitHubTarget[]): void {
    for (const repo of this.repoList ?? []) {
      for (const worktree of repo.taskWorktrees) {
        const changed = targets.some(
          (target) =>
            target.kind === "branch" &&
            target.repoSlug === repo.githubRepoSlug &&
            target.branch === worktree.branch,
        );
        if (changed) {
          this.dependencies.pullRequestChanged(worktree.worktreeId);
        }
      }
    }
  }

  // 並び替えは renderer が持っている一覧の全 task worktree を順に送る。書けなかった時は
  // 一覧が古かった時なので、error center には残さない。renderer は今の並びに戻す。
  async reorderTaskWorktrees(repoId: string, worktreePaths: string[]): Promise<Result<void>> {
    const repo = this.repos.findById(repoId);
    if (!repo || !(await saveTaskWorktreeOrder(repo, worktreePaths))) {
      return fail(null);
    }
    await this.dependencies.notifyRepoListChanged();
    return ok(undefined);
  }

  async create(
    repoPath: string,
    branchName: string,
  ): Promise<Result<CreatedTaskWorktree, { message: string; detail?: string }>> {
    return this.createWithGit(repoPath, branchName, (worktreePath) =>
      createWorktree(repoPath, worktreePath, branchName),
    );
  }

  async createForRepoPath(
    repoPath: string,
    branchName: string,
  ): Promise<Result<{ worktreePath: string; branchName: string }, { message: string }>> {
    const result = await this.createWithGit(repoPath, branchName, (worktreePath) =>
      createWorktree(repoPath, worktreePath, branchName),
    );
    if (!result.ok) {
      return result;
    }
    return ok({
      worktreePath: resolveTaskWorktreePath(repoPath, branchName),
      branchName,
    });
  }

  // 第 2 の worktree 作成方法。branch を HEAD から切る代わりに origin から取り込む。
  async createFromRemoteBranch(
    repoPath: string,
    branchName: string,
  ): Promise<Result<CreatedTaskWorktree, { message: string; detail?: string }>> {
    return this.createWithGit(repoPath, branchName, async (worktreePath) => {
      await fetchOriginBranch(repoPath, branchName);
      await createWorktreeFromOriginBranch(repoPath, worktreePath, branchName);
    });
  }

  // 両方の作成方法で共通の、名前解決・事前チェック・作成後の登録。branch の作り方だけが違う。
  private async createWithGit(
    repoPath: string,
    branchName: string,
    runGitCreate: (worktreePath: string) => Promise<void>,
  ): Promise<Result<CreatedTaskWorktree, AppError>> {
    const worktreeName = branchName.replace(/\//g, "-");
    const worktreePath = resolveTaskWorktreePath(repoPath, branchName);

    const repo = this.repos.findByPath(repoPath);
    if (!repo) {
      const appError: AppError = {
        code: "unknown",
        message: `Repository "${repoPath}" is not registered in Yuru. Run \`yuru add <directory>\` first.`,
      };
      this.errors.recordAppError(appError);
      return fail(appError);
    }

    if (fs.existsSync(worktreePath)) {
      const appError: AppError = {
        code: "filesystem_failed",
        message: `Worktree "${worktreeName}" already exists`,
      };
      this.errors.recordAppError(appError);
      return fail(appError);
    }
    if (await branchExists(repoPath, branchName)) {
      const appError: AppError = {
        code: "git_failed",
        message: `Branch "${branchName}" already exists`,
      };
      this.errors.recordAppError(appError);
      return fail(appError);
    }

    try {
      await runGitCreate(worktreePath);
    } catch (error) {
      const appError = this.errors.toAppError(error, { command: "git" });
      this.errors.recordAppError(appError);
      return fail(appError);
    }
    this.watchRepos();
    await this.dependencies.notifyRepoListChanged();
    return ok({ worktreeId: toWorktreeId(repo.id, worktreePath) });
  }

  // 確認ダイアログを閉じる前の削除準備。通常削除の初回だけ force が必要か先に確認し、
  // force が必要ならセッションを止める前に renderer へ返す。削除が承認された後は Yuru が
  // 起動したセッションを止め、それでも残ったプロセスに明示確認を取る。確認済みプロセスは
  // PID と command を照合してから SIGTERM を送り、全件の終了を確認して ready を返す。
  async prepareRemoval(
    worktreeId: string,
    force: boolean,
    processesToStop?: WorktreeProcessRef[],
  ): Promise<Result<WorktreeRemovalPreparationOutcome>> {
    const worktree = await this.find(worktreeId);
    if (!worktree) {
      return this.errors.failAndReport({
        code: "unknown",
        message: "This worktree no longer exists.",
      });
    }

    try {
      // process_alive からの再実行では force の要否を再検査しない。準備中や実削除中に状態が
      // 変わった場合は executeWorktreeRemoval の失敗として記録し、次の操作で再確認する。
      if (!force && !processesToStop) {
        if (await isWorktreeDirty(worktree.worktreePath)) {
          return ok({ status: "dirty" });
        }
        if (await hasInitializedSubmodules(worktree.worktreePath)) {
          return ok({ status: "submodule" });
        }
      }

      await this.stopProcessesBeforeRemoval(worktree.worktreePath);

      let liveProcesses = await listLiveProcessesInWorktree(
        worktree.worktreePath,
        worktree.repoPath,
      );
      if (liveProcesses.length > 0) {
        if (!processesToStop) {
          return ok({ status: "process_alive", processes: liveProcesses });
        }

        const approvedProcesses = new Map(
          processesToStop.map((processInfo) => [processInfo.pid, processInfo.command]),
        );
        const hasUnapprovedProcess = liveProcesses.some(
          (processInfo) => approvedProcesses.get(processInfo.pid) !== processInfo.command,
        );
        if (hasUnapprovedProcess) {
          return ok({ status: "process_alive", processes: liveProcesses });
        }

        for (const processInfo of liveProcesses) {
          try {
            process.kill(processInfo.pid, "SIGTERM");
          } catch (error) {
            if (!(isErrnoException(error) && error.code === "ESRCH")) {
              throw error;
            }
          }
        }

        const deadline = Date.now() + WORKTREE_PROCESS_TERMINATION_GRACE_MS;
        while (
          Date.now() < deadline &&
          (await hasLiveProcessInWorktree(worktree.worktreePath, worktree.repoPath))
        ) {
          await wait(WORKTREE_PROCESS_POLL_INTERVAL_MS);
        }

        liveProcesses = await listLiveProcessesInWorktree(worktree.worktreePath, worktree.repoPath);
        if (liveProcesses.length > 0) {
          return ok({ status: "process_alive", processes: liveProcesses });
        }
      }

      return ok({ status: "ready" });
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error));
    }
  }

  // ready 後のバックグラウンド削除。ここから確認ダイアログへ状態を戻すことはない。
  // 準備後に新しいプロセスや dirty が発生した場合は warning、その他の失敗は error center に
  // 記録し、renderer は一覧を再取得して再試行可能な状態へ戻す。
  async executeRemoval(worktreeId: string, force: boolean): Promise<Result<void>> {
    const worktree = await this.find(worktreeId);
    if (!worktree) {
      return this.errors.failAndReport({
        code: "unknown",
        message: "This worktree no longer exists.",
      });
    }

    try {
      await this.stopProcessesBeforeRemoval(worktree.worktreePath);
      const liveProcesses = await listLiveProcessesInWorktree(
        worktree.worktreePath,
        worktree.repoPath,
      );
      if (liveProcesses.length > 0) {
        return this.errors.failAndWarn({
          code: "unknown",
          message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
          detail: `${liveProcesses.length} process${
            liveProcesses.length === 1 ? "" : "es"
          } started using it after confirmation. Try removing it again.`,
        });
      }
    } catch (error) {
      return this.errors.failAndReport(this.errors.toAppError(error));
    }

    try {
      // git worktree のロックは .git 配下に残るファイルで、かけたプロセス (Claude Code など) が
      // 異常終了すると残留する。生きたプロセスがないことを再確認済みなので、解除してから消す。
      if (worktree.locked) {
        await unlockGitWorktree(worktree.repoPath, worktree.worktreePath);
      }
      if (force) {
        await removeGitWorktreeForce(worktree.repoPath, worktree.worktreePath);
      } else {
        await removeGitWorktree(worktree.repoPath, worktree.worktreePath);
      }
    } catch (error) {
      if (!force && (await isWorktreeDirty(worktree.worktreePath))) {
        return this.errors.failAndWarn({
          code: "git_failed",
          message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
          detail: "It has uncommitted changes. Try removing it again.",
        });
      }
      return this.errors.failAndReport(this.errors.toAppError(error, { command: "git" }));
    }

    for (const listener of this.removalListeners) {
      listener.onRemoved?.(worktreeId, worktree.worktreePath);
    }
    await this.dependencies.notifyRepoListChanged();
    return ok(undefined);
  }

  private async stopProcessesBeforeRemoval(worktreePath: string): Promise<void> {
    await Promise.all(
      this.removalListeners.map((listener) => listener.stopProcesses?.(worktreePath)),
    );
  }

  async find(worktreeId: string): Promise<{
    repoId: string;
    repoPath: string;
    worktreePath: string;
    branch: string | null;
    headSha: string | null;
    locked: boolean;
  } | null> {
    for (const repo of this.repos.list()) {
      if (!(await isSupportedGitRepo(repo.repoPath))) {
        continue;
      }
      if (toWorktreeId(repo.id, repo.repoPath) === worktreeId) {
        const [branch, headSha] = await Promise.all([
          getCurrentBranch(repo.repoPath),
          getHeadSha(repo.repoPath),
        ]);
        return {
          repoId: repo.id,
          repoPath: repo.repoPath,
          worktreePath: repo.repoPath,
          branch,
          headSha,
          // main worktree は git の仕様上ロックできない
          locked: false,
        };
      }
      const worktrees = await listWorktrees(repo.repoPath);
      const worktree = worktrees.find((entry) => toWorktreeId(repo.id, entry.path) === worktreeId);
      if (worktree) {
        return {
          repoId: repo.id,
          repoPath: repo.repoPath,
          worktreePath: worktree.path,
          branch: worktree.branch,
          headSha: worktree.headSha,
          locked: worktree.locked,
        };
      }
    }
    return null;
  }
}
