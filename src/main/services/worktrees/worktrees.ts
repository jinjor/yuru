import fs from "fs";
import path from "path";
import type { Repos } from "../repos/index.js";
import type { RepoMetadata } from "../../metadata.js";
import { loadRepoList } from "./repo-list.js";
import { WorktreeWatcher } from "./watcher.js";
import { toRepoId, toWorktreeId, toWorktreePath, toWorktreePathKey } from "./worktree-identity.js";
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
  CreateWorktreeError,
  RepoListItem,
  WorktreeListItem,
  WorktreeProcessRef,
  WorktreeRemovalError,
  WorktreeRemovalPreparationOutcome,
} from "../../../shared/worktrees.js";
import type { Result } from "../../../shared/result.js";
import { isErrnoException } from "../../infra/errno.js";
import { saveTaskWorktreeOrder } from "./worktree-order.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

const WORKTREE_PROCESS_TERMINATION_GRACE_MS = 2000;
const WORKTREE_PROCESS_POLL_INTERVAL_MS = 100;

function resolveTaskWorktreePath(repoPath: string, branchName: string): string {
  return path.join(repoPath, ".yuru", "worktrees", branchName.replace(/\//g, "-"));
}

// task worktree の branch の PR。repo 直下 (main worktree) の PR は扱わないので頼まない。
function branchTarget(repo: RepoListItem, worktree: WorktreeListItem): GitHubTarget | null {
  return repo.githubRepoSlug && worktree.branch
    ? { kind: "branch", repoSlug: repo.githubRepoSlug, branch: worktree.branch }
    : null;
}

function createWorktreeErrorMessage(error: CreateWorktreeError): string {
  switch (error.kind) {
    case "repo-not-registered":
      return `Repository "${error.repoPath}" is not registered in Yuru. Run \`yuru add <directory>\` first.`;
    case "worktree-exists":
      return `Worktree "${error.worktreeName}" already exists`;
    case "branch-exists":
      return `Branch "${error.branchName}" already exists`;
    case "git-failed":
      return error.detail ?? error.message;
  }
}

interface WorktreesDependencies {
  // repo と worktree の一覧が変わったことを画面に知らせる。読み直した一覧を送り終えてから
  // 解決する。renderer から頼まれた操作は、これを待ってから返す。
  notifyRepoListChanged(): Promise<void>;
  // worktree の PR が変わった。
  pullRequestChanged(worktreeId: string): void;
}

// 登録された repo 1 つぶんの task worktree の path。Git の worktree 一覧を読めなかった repo は、
// path の代わりに読めなかった理由を持つ。
export interface RepoTaskWorktreePaths {
  repoId: string;
  repoPath: string;
  worktreePaths: { ok: true; data: string[] } | { ok: false; error: unknown };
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
  private repoListSequence = 0;
  // Yuru の外での worktree の増減の監視。始める前と止めた後は null。
  private worktreeWatcher: WorktreeWatcher | null = null;
  private readonly branchPullRequests: GitHubSubscription;
  private readonly removalListeners: WorktreeRemovalListener[] = [];

  constructor(
    dependencies: WorktreesDependencies,
    services: { repos: Repos; gitHub: GitHub; errors: Errors },
  ) {
    this.dependencies = dependencies;
    this.errors = services.errors;
    this.repos = services.repos;
    this.gitHub = services.gitHub;
    this.gitHubStatus = services.gitHub.getGitHubStatus();
    this.branchPullRequests = this.gitHubStatus.subscribe((targets) => {
      this.pullRequestsChanged(targets);
    });
  }

  // worktree の削除の知らせを受ける。worktree に結びつくものを持つ service が、作られたときに頼む。
  addRemovalListener(listener: WorktreeRemovalListener): void {
    this.removalListeners.push(listener);
  }

  // worktree の作業ツリーのルート。worktree が既に無ければ null。
  resolveRoot(worktreeId: string): Promise<string | null> {
    return resolveWorktreeRoot(worktreeId);
  }

  // worktree の repo。worktree ID は repo の ID を含むので、Git に問い合わせずに引ける。repo が
  // 登録されていなければ null。
  findWorktreeRepo(worktreeId: string): RepoMetadata | null {
    const repoId = toRepoId(worktreeId);
    return repoId ? this.repos.findById(repoId) : null;
  }

  // repo の worktree の ID。同じ worktree を指す path なら、どう書かれていても同じ ID になる。
  toWorktreeId(repoId: string, worktreePath: string): string {
    return toWorktreeId(repoId, worktreePath);
  }

  // ID の worktree の path。Git に問い合わせず、実在も確かめない。worktree ID でなければ null。
  toWorktreePath(worktreeId: string): string | null {
    return toWorktreePath(worktreeId);
  }

  // 同じ worktree を指す path なら同じになる値。path で worktree を突き合わせる時に使う。
  toWorktreePathKey(worktreePath: string): string {
    return toWorktreePathKey(worktreePath);
  }

  // 登録された repo ごとの task worktree の path。path は findWorktree と同じく正規化してある。
  async listTaskWorktreePathsByRepo(): Promise<RepoTaskWorktreePaths[]> {
    const result: RepoTaskWorktreePaths[] = [];
    for (const repo of this.repos.listRepos()) {
      result.push({
        repoId: repo.id,
        repoPath: repo.repoPath,
        worktreePaths: await this.listTaskWorktreePaths(repo.repoPath),
      });
    }
    return result;
  }

  private async listTaskWorktreePaths(
    repoPath: string,
  ): Promise<RepoTaskWorktreePaths["worktreePaths"]> {
    let gitWorktrees;
    try {
      gitWorktrees = await listWorktrees(repoPath);
    } catch (error) {
      return { ok: false, error };
    }
    return { ok: true, data: gitWorktrees.map((worktree) => toWorktreePathKey(worktree.path)) };
  }

  // path にある worktree の ID。登録された repo ごとに Git の worktree 一覧を読んで探す。
  // どの repo の worktree でもなければ null。
  async findWorktreeId(worktreePath: string): Promise<string | null> {
    const worktreePathKey = toWorktreePathKey(worktreePath);
    for (const repo of this.repos.listRepos()) {
      if (!(await isSupportedGitRepo(repo.repoPath))) {
        continue;
      }
      const worktrees = await listWorktrees(repo.repoPath);
      if (worktrees.some((worktree) => toWorktreePathKey(worktree.path) === worktreePathKey)) {
        return toWorktreeId(repo.id, worktreePathKey);
      }
    }
    return null;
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
    this.worktreeWatcher?.setRepos(this.repos.listRepos().map((repo) => repo.repoPath));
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

  // 一覧を読み直し、監視対象と GitHub に頼む branch を最新にそろえる。branch か head が
  // 動いた worktree には、PR も変わったと知らせる。
  async listRepos(): Promise<RepoListItem[]> {
    const sequence = ++this.repoListSequence;
    const repoList = await loadRepoList(this.repos.listRepos(), (repoPath) =>
      this.gitHub.getRepoSlug(repoPath),
    );
    if (sequence !== this.repoListSequence) {
      return repoList;
    }
    this.watchRepos();
    const previous = this.repoList;
    this.repoList = repoList;
    this.branchPullRequests.setTargets(
      repoList.flatMap((repo) =>
        repo.taskWorktrees.flatMap((worktree) => branchTarget(repo, worktree) ?? []),
      ),
    );
    if (previous) {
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
    return repoList;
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
  async reorderTaskWorktrees(repoId: string, worktreePaths: string[]): Promise<void> {
    const repo = this.repos.findById(repoId);
    if (!repo || !(await saveTaskWorktreeOrder(repo, worktreePaths))) {
      return;
    }
    await this.dependencies.notifyRepoListChanged();
  }

  async createTaskWorktree(
    repoPath: string,
    branchName: string,
  ): Promise<Result<CreatedTaskWorktree, CreateWorktreeError>> {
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
      return fail({ message: createWorktreeErrorMessage(result.error) });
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
  ): Promise<Result<CreatedTaskWorktree, CreateWorktreeError>> {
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
  ): Promise<Result<CreatedTaskWorktree, CreateWorktreeError>> {
    const worktreeName = branchName.replace(/\//g, "-");
    const worktreePath = resolveTaskWorktreePath(repoPath, branchName);

    const repo = this.repos.findByPath(repoPath);
    if (!repo) {
      return fail({ kind: "repo-not-registered", repoPath });
    }

    if (fs.existsSync(worktreePath)) {
      return fail({ kind: "worktree-exists", worktreeName });
    }
    if (await branchExists(repoPath, branchName)) {
      return fail({ kind: "branch-exists", branchName });
    }

    try {
      await runGitCreate(worktreePath);
    } catch (error) {
      const appError = this.errors.toAppError(error, { command: "git" });
      return fail({ kind: "git-failed", message: appError.message, detail: appError.detail });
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
    processesToStop: WorktreeProcessRef[] | null,
  ): Promise<WorktreeRemovalPreparationOutcome> {
    const worktree = await this.findWorktree(worktreeId);
    if (!worktree) {
      throw new Error("This worktree no longer exists.");
    }

    // process_alive からの再実行では force の要否を再検査しない。準備中や実削除中に状態が
    // 変わった場合は executeWorktreeRemoval の失敗として記録し、次の操作で再確認する。
    if (!force && !processesToStop) {
      if (await isWorktreeDirty(worktree.worktreePath)) {
        return { status: "dirty" };
      }
      if (await hasInitializedSubmodules(worktree.worktreePath)) {
        return { status: "submodule" };
      }
    }

    await this.stopProcessesBeforeRemoval(worktree.worktreePath);

    let liveProcesses = await listLiveProcessesInWorktree(worktree.worktreePath, worktree.repoPath);
    if (liveProcesses.length > 0) {
      if (!processesToStop) {
        return { status: "process_alive", processes: liveProcesses };
      }

      const approvedProcesses = new Map(
        processesToStop.map((processInfo) => [processInfo.pid, processInfo.command]),
      );
      const hasUnapprovedProcess = liveProcesses.some(
        (processInfo) => approvedProcesses.get(processInfo.pid) !== processInfo.command,
      );
      if (hasUnapprovedProcess) {
        return { status: "process_alive", processes: liveProcesses };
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
        await new Promise<void>((resolve) => {
          setTimeout(resolve, WORKTREE_PROCESS_POLL_INTERVAL_MS);
        });
      }

      liveProcesses = await listLiveProcessesInWorktree(worktree.worktreePath, worktree.repoPath);
      if (liveProcesses.length > 0) {
        return { status: "process_alive", processes: liveProcesses };
      }
    }

    return { status: "ready" };
  }

  // ready 後のバックグラウンド削除。ここから確認ダイアログへ状態を戻すことはない。
  // 準備後に新しいプロセスや dirty が発生した場合は warning、その他の失敗は error center に
  // 記録し、成功・失敗にかかわらず一覧を再取得して最新の状態へ揃える。
  async executeRemoval(
    worktreeId: string,
    force: boolean,
  ): Promise<Result<void, WorktreeRemovalError>> {
    try {
      return await this.runRemoval(worktreeId, force);
    } finally {
      await this.dependencies.notifyRepoListChanged();
    }
  }

  private async runRemoval(
    worktreeId: string,
    force: boolean,
  ): Promise<Result<void, WorktreeRemovalError>> {
    const worktree = await this.findWorktree(worktreeId);
    if (!worktree) {
      throw new Error("This worktree no longer exists.");
    }

    await this.stopProcessesBeforeRemoval(worktree.worktreePath);
    const liveProcesses = await listLiveProcessesInWorktree(
      worktree.worktreePath,
      worktree.repoPath,
    );
    if (liveProcesses.length > 0) {
      this.errors.recordAppWarning({
        code: "unknown",
        message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
        detail: `${liveProcesses.length} process${
          liveProcesses.length === 1 ? "" : "es"
        } started using it after confirmation. Try removing it again.`,
      });
      return fail({ kind: "processes-started" });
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
        this.errors.recordAppWarning({
          code: "git_failed",
          message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
          detail: "It has uncommitted changes. Try removing it again.",
        });
        return fail({ kind: "became-dirty" });
      }
      throw error;
    }

    this.notifyWorktreeRemoved(worktreeId, worktree.worktreePath);
    return ok(undefined);
  }

  private notifyWorktreeRemoved(worktreeId: string, worktreePath: string): void {
    const errors: unknown[] = [];
    for (const listener of this.removalListeners) {
      try {
        listener.onRemoved?.(worktreeId, worktreePath);
      } catch (error) {
        errors.push(error);
      }
    }
    for (const error of errors.slice(1)) {
      this.errors.recordAppError(this.errors.toAppError(error));
    }
    if (errors.length > 0) {
      throw errors[0];
    }
  }

  private async stopProcessesBeforeRemoval(worktreePath: string): Promise<void> {
    await Promise.all(
      this.removalListeners.map((listener) => listener.stopProcesses?.(worktreePath)),
    );
  }

  // worktree の repo と Git の位置。worktreePath は toWorktreePathKey で正規化してあり、同じ
  // worktree なら、どこから引いても同じ文字列になる。削除の知らせで渡す path も同じ。
  async findWorktree(worktreeId: string): Promise<{
    repoId: string;
    repoPath: string;
    worktreePath: string;
    branch: string | null;
    headSha: string | null;
    locked: boolean;
  } | null> {
    const repoId = toRepoId(worktreeId);
    const repo = repoId ? this.repos.findById(repoId) : null;
    if (!repo || !(await isSupportedGitRepo(repo.repoPath))) {
      return null;
    }
    if (toWorktreeId(repo.id, repo.repoPath) === worktreeId) {
      const [branch, headSha] = await Promise.all([
        getCurrentBranch(repo.repoPath),
        getHeadSha(repo.repoPath),
      ]);
      return {
        repoId: repo.id,
        repoPath: repo.repoPath,
        worktreePath: toWorktreePathKey(repo.repoPath),
        branch,
        headSha,
        // main worktree は git の仕様上ロックできない
        locked: false,
      };
    }
    const worktrees = await listWorktrees(repo.repoPath);
    const worktree = worktrees.find((entry) => toWorktreeId(repo.id, entry.path) === worktreeId);
    if (!worktree) {
      return null;
    }
    return {
      repoId: repo.id,
      repoPath: repo.repoPath,
      worktreePath: toWorktreePathKey(worktree.path),
      branch: worktree.branch,
      headSha: worktree.headSha,
      locked: worktree.locked,
    };
  }
}
