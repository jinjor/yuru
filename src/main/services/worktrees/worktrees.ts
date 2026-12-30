import path from "path";
import type { Repos } from "../repos/index.js";
import type { RepoMetadata } from "../../metadata.js";
import { loadRepoList } from "./repo-list.js";
import { WorktreeWatcher } from "./watcher.js";
import { extractRepoId, buildWorktreeId, normalizeWorktreePathKey } from "./worktree-identity.js";
import { getCurrentBranch, getHeadSha, isSupportedGitRepo } from "../../infra/git/repo.js";
import {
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
  RepoListItem,
  WorktreeListItem,
  WorktreeProcessRef,
  WorktreeRemovalError,
  WorktreeRemovalPreparationOutcome,
} from "../../../shared/worktrees.js";
import type { Result } from "../../../shared/result.js";
import { isErrnoException } from "../../infra/errno.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

const WORKTREE_PROCESS_TERMINATION_GRACE_MS = 2000;
const WORKTREE_PROCESS_POLL_INTERVAL_MS = 100;

function buildBranchTarget(repo: RepoListItem, worktree: WorktreeListItem): GitHubTarget | null {
  return repo.githubRepoSlug && worktree.branch
    ? { kind: "branch", repoSlug: repo.githubRepoSlug, branch: worktree.branch }
    : null;
}

interface WorktreesDependencies {
  onRepoListChanged(): Promise<void>;
  onPullRequestChanged(worktreeId: string): void;
}

interface WorktreeRemovalListener {
  stopProcesses?: (worktreePath: string) => Promise<void>;
  onRemoved?: (worktreeId: string, worktreePath: string) => void;
}

export class Worktrees {
  private readonly dependencies: WorktreesDependencies;
  private readonly gitHubStatus: GitHubStatus;
  private readonly repos: Repos;
  private readonly gitHub: GitHub;
  private readonly errors: Errors;
  private repoList: RepoListItem[] | null = null;
  private repoListSequence = 0;
  private worktreeWatcher: WorktreeWatcher | null = null;
  private readonly branchPullRequests: GitHubSubscription;
  private readonly removalListeners: WorktreeRemovalListener[] = [];
  private readonly repoListListeners: ((repoList: readonly RepoListItem[]) => void)[] = [];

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
      this.handlePullRequestsChanged(targets);
    });
  }

  addRemovalListener(listener: WorktreeRemovalListener): void {
    this.removalListeners.push(listener);
  }

  addRepoListListener(listener: (repoList: readonly RepoListItem[]) => void): void {
    this.repoListListeners.push(listener);
  }

  getLatestRepoList(): RepoListItem[] | null {
    return this.repoList;
  }

  resolveRoot(worktreeId: string): Promise<string | null> {
    return resolveWorktreeRoot(worktreeId);
  }

  findWorktreeRepo(worktreeId: string): RepoMetadata | null {
    const repoId = extractRepoId(worktreeId);
    return repoId ? this.repos.findById(repoId) : null;
  }

  async findWorktreeId(worktreePath: string): Promise<string | null> {
    const worktreePathKey = normalizeWorktreePathKey(worktreePath);
    const repos = this.repos.listRepos();
    const mainRepo = repos.find(
      (repo) => normalizeWorktreePathKey(repo.repoPath) === worktreePathKey,
    );
    if (mainRepo) {
      return buildWorktreeId(mainRepo.id, worktreePathKey);
    }
    for (const repo of repos) {
      if (!(await isSupportedGitRepo(repo.repoPath))) {
        continue;
      }
      const worktrees = await listWorktrees(repo.repoPath);
      if (
        worktrees.some((worktree) => normalizeWorktreePathKey(worktree.path) === worktreePathKey)
      ) {
        return buildWorktreeId(repo.id, worktreePathKey);
      }
    }
    return null;
  }

  startWatching(): void {
    if (this.worktreeWatcher) {
      return;
    }
    this.worktreeWatcher = new WorktreeWatcher();
    this.worktreeWatcher.onChange(() => {
      this.watchRepos();
      void this.dependencies.onRepoListChanged();
    });
    this.watchRepos();
  }

  stopWatching(): void {
    this.worktreeWatcher?.stop();
    this.worktreeWatcher = null;
  }

  private watchRepos(): void {
    this.worktreeWatcher?.setRepos(this.repos.listRepos().map((repo) => repo.repoPath));
  }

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
        repo.taskWorktrees.flatMap((worktree) => buildBranchTarget(repo, worktree) ?? []),
      ),
    );
    if (previous) {
      const buildHeadKey = (worktree: WorktreeListItem) =>
        `${worktree.branch}\0${worktree.headSha}`;
      const previousHeads = new Map(
        previous
          .flatMap((repo) => repo.taskWorktrees)
          .map((worktree) => [worktree.worktreeId, buildHeadKey(worktree)]),
      );
      for (const worktree of repoList.flatMap((repo) => repo.taskWorktrees)) {
        if (previousHeads.get(worktree.worktreeId) !== buildHeadKey(worktree)) {
          this.dependencies.onPullRequestChanged(worktree.worktreeId);
        }
      }
    }
    for (const listener of this.repoListListeners) {
      listener(repoList);
    }
    return repoList;
  }

  private handlePullRequestsChanged(targets: readonly GitHubTarget[]): void {
    for (const repo of this.repoList ?? []) {
      for (const worktree of repo.taskWorktrees) {
        const changed = targets.some(
          (target) =>
            target.kind === "branch" &&
            target.repoSlug === repo.githubRepoSlug &&
            target.branch === worktree.branch,
        );
        if (changed) {
          this.dependencies.onPullRequestChanged(worktree.worktreeId);
        }
      }
    }
  }

  async prepareRemoval(
    worktreeId: string,
    force: boolean,
    processesToStop: WorktreeProcessRef[] | null,
  ): Promise<WorktreeRemovalPreparationOutcome> {
    const worktree = await this.findWorktree(worktreeId);
    if (!worktree) {
      throw new Error("This worktree no longer exists.");
    }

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

  async executeRemoval(
    worktreeId: string,
    force: boolean,
  ): Promise<Result<void, WorktreeRemovalError>> {
    try {
      return await this.runRemoval(worktreeId, force);
    } finally {
      await this.dependencies.onRepoListChanged();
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
      this.errors.recordAppError(this.errors.formatAppError(error));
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

  private async findWorktree(worktreeId: string): Promise<{
    repoId: string;
    repoPath: string;
    worktreePath: string;
    branch: string | null;
    headSha: string | null;
    locked: boolean;
  } | null> {
    const repoId = extractRepoId(worktreeId);
    const repo = repoId ? this.repos.findById(repoId) : null;
    if (!repo || !(await isSupportedGitRepo(repo.repoPath))) {
      return null;
    }
    if (buildWorktreeId(repo.id, repo.repoPath) === worktreeId) {
      const [branch, headSha] = await Promise.all([
        getCurrentBranch(repo.repoPath),
        getHeadSha(repo.repoPath),
      ]);
      return {
        repoId: repo.id,
        repoPath: repo.repoPath,
        worktreePath: normalizeWorktreePathKey(repo.repoPath),
        branch,
        headSha,
        locked: false,
      };
    }
    const worktrees = await listWorktrees(repo.repoPath);
    const worktree = worktrees.find((entry) => buildWorktreeId(repo.id, entry.path) === worktreeId);
    if (!worktree) {
      return null;
    }
    return {
      repoId: repo.id,
      repoPath: repo.repoPath,
      worktreePath: normalizeWorktreePathKey(worktree.path),
      branch: worktree.branch,
      headSha: worktree.headSha,
      locked: worktree.locked,
    };
  }
}
