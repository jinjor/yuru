import type { GitChangeScope, GitPathState, WorktreeGitState } from "../../../shared/changes.js";
import type { RawDiffEntry } from "../../infra/git/diff.js";
import { getHeadSha } from "../../infra/git/repo.js";
import type { Errors } from "../errors/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { resolveGitBaseBranch, type GitBaseBranch } from "./base.js";
import { buildChangeFiles } from "./change-files.js";
import { loadCommittedChanges, type LoadedCommittedChanges } from "./committed.js";
import { loadGitPathStates } from "./path-states.js";
import {
  readCurrentDiffContent,
  readDiffBuffers,
  resolveDiffSources,
  type DiffBuffers,
  type DiffSources,
} from "./diff-source.js";

// Changes が 1 回の読み込みで取得した worktree の Git スナップショット。
// 他のサービスが同じ git status や base 解決を二度走らせずに参照するためのもの。
export interface ChangesSnapshot {
  worktreePath: string;
  // 画面に送るのと同じ git の状態。
  gitState: WorktreeGitState;
  // committed changes の取得に失敗した場合は undefined、base branch が見つからなかった場合は null。
  base: GitBaseBranch | null | undefined;
  committedEntries: readonly RawDiffEntry[];
  // HEAD の commit。まだ commit が無い repo では null。
  headSha: string | null;
}

interface LoadedWorktreeGitState {
  gitState: WorktreeGitState;
  snapshot: ChangesSnapshot | null;
}

const EMPTY_GIT_STATE: WorktreeGitState = {
  pathStates: [],
  changedPaths: [],
  conflictedFiles: [],
  stagedFiles: [],
  unstagedFiles: [],
  committedChanges: null,
};

// worktree の Changes の表示に要る git の状態。
export class Changes {
  private readonly errors: Errors;
  private readonly worktrees: Worktrees;
  private readonly snapshots = new Map<string, ChangesSnapshot>();
  private readonly inFlightLoads = new Map<string, Promise<LoadedWorktreeGitState>>();
  private readonly snapshotListeners: Array<(worktreeId: string) => void> = [];

  constructor(services: { errors: Errors; worktrees: Worktrees }) {
    this.errors = services.errors;
    this.worktrees = services.worktrees;
    this.worktrees.addRemovalListener({
      onRemoved: (worktreeId) => {
        this.snapshots.delete(worktreeId);
      },
    });
  }

  addSnapshotListener(listener: (worktreeId: string) => void): void {
    this.snapshotListeners.push(listener);
  }

  forgetSnapshot(worktreeId: string): void {
    this.snapshots.delete(worktreeId);
  }

  getCachedSnapshot(worktreeId: string): ChangesSnapshot | null {
    return this.snapshots.get(worktreeId) ?? null;
  }

  async getSnapshot(worktreeId: string): Promise<ChangesSnapshot | null> {
    const cached = this.snapshots.get(worktreeId);
    if (cached) {
      return cached;
    }
    return (await this.loadWorktreeGitState(worktreeId)).snapshot;
  }

  // Changes の表示に要る状態をまとめて読む。読めなかった部分は空として返す。
  async loadGitState(worktreeId: string): Promise<WorktreeGitState> {
    return (await this.loadWorktreeGitState(worktreeId)).gitState;
  }

  resolveBaseBranch(worktreePath: string): Promise<GitBaseBranch | null> {
    return resolveGitBaseBranch(worktreePath);
  }

  resolveDiffSources(
    worktreePath: string,
    filePath: string,
    scope: GitChangeScope | null,
    baseBranch?: GitBaseBranch | null,
  ): Promise<DiffSources> {
    return resolveDiffSources(worktreePath, filePath, scope, baseBranch);
  }

  async loadDiffBuffers(
    worktreePath: string,
    filePath: string,
    scope: GitChangeScope | null,
    baseBranch?: GitBaseBranch | null,
  ): Promise<DiffBuffers> {
    const sources = await resolveDiffSources(worktreePath, filePath, scope, baseBranch);
    return readDiffBuffers(worktreePath, sources);
  }

  readCurrentDiffContent(
    worktreePath: string,
    filePath: string,
    scope: GitChangeScope | null,
  ): Promise<Buffer | null> {
    return readCurrentDiffContent(worktreePath, filePath, scope);
  }

  private loadWorktreeGitState(worktreeId: string): Promise<LoadedWorktreeGitState> {
    const inFlight = this.inFlightLoads.get(worktreeId);
    if (inFlight) {
      return inFlight;
    }
    const hadPrevious = this.snapshots.has(worktreeId);
    const load = this.readWorktreeGitState(worktreeId)
      .then((loaded) => {
        if (loaded.snapshot) {
          this.snapshots.set(worktreeId, loaded.snapshot);
        } else {
          this.snapshots.delete(worktreeId);
        }
        if (hadPrevious) {
          for (const listener of this.snapshotListeners) {
            listener(worktreeId);
          }
        }
        return loaded;
      })
      .finally(() => {
        if (this.inFlightLoads.get(worktreeId) === load) {
          this.inFlightLoads.delete(worktreeId);
        }
      });
    this.inFlightLoads.set(worktreeId, load);
    return load;
  }

  private async readWorktreeGitState(worktreeId: string): Promise<LoadedWorktreeGitState> {
    const worktreePath = await this.worktrees.resolveRoot(worktreeId);
    if (!worktreePath) {
      return { gitState: EMPTY_GIT_STATE, snapshot: null };
    }

    const [pathStates, committed, headSha] = await Promise.all([
      this.readPathStates(worktreePath),
      this.readCommittedChanges(worktreePath),
      this.readHeadSha(worktreePath),
    ]);
    const gitState: WorktreeGitState = {
      pathStates,
      ...buildChangeFiles(pathStates),
      committedChanges: committed?.committedChanges ?? null,
    };
    return {
      gitState,
      snapshot: {
        worktreePath,
        gitState,
        base: committed ? committed.base : undefined,
        committedEntries: committed?.entries ?? [],
        headSha,
      },
    };
  }

  private async readPathStates(worktreePath: string): Promise<GitPathState[]> {
    try {
      return await loadGitPathStates(worktreePath);
    } catch (error) {
      // 3 秒ポーリングで呼ばれるため、失敗は警告として記録しつつ Changes は空表示にする。
      this.errors.recordAppWarning(this.errors.toAppError(error, { command: "git" }));
      return [];
    }
  }

  private async readCommittedChanges(worktreePath: string): Promise<LoadedCommittedChanges | null> {
    try {
      return await loadCommittedChanges(worktreePath);
    } catch (error) {
      this.errors.recordAppError(this.errors.toAppError(error, { command: "git" }));
      return null;
    }
  }

  private async readHeadSha(worktreePath: string): Promise<string | null> {
    try {
      return await getHeadSha(worktreePath);
    } catch (error) {
      this.errors.recordAppError(this.errors.toAppError(error, { command: "git" }));
      return null;
    }
  }
}
