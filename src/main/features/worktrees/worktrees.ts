import fs from "fs";
import path from "path";
import {
  saveRepoOrder,
  findRepoByPath,
  loadMetadata,
  loadRepos,
  removeTaskWorktreeByPath,
  upsertTaskWorktree,
} from "../../repos/metadata.js";
import { loadRepoList } from "../../repos/repo-list.js";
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
import {
  hasLiveProcessInWorktree,
  listLiveProcessesInWorktree,
} from "../../repos/process-check.js";
import { getGitHubRepoSlug } from "../github/index.js";
import type {
  CreatedTaskWorktree,
  WorktreeProcessRef,
  WorktreeRemovalPreparationOutcome,
} from "../../../shared/worktrees.js";
import type { Result } from "../../../shared/ipc.js";
import { toAppError } from "../../errors/app-error.js";
import { fail, failAndReport, failAndWarn, ok } from "../../errors/result.js";
import { isErrnoException } from "../../infra/errno.js";
import { saveTaskWorktreeOrder } from "../../repos/worktree-order.js";

const WORKTREE_PROCESS_TERMINATION_GRACE_MS = 2000;
const WORKTREE_PROCESS_POLL_INTERVAL_MS = 100;

function resolveTaskWorktreePath(repoPath: string, branchName: string): string {
  return path.join(repoPath, ".yuru", "worktrees", branchName.replace(/\//g, "-"));
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

export interface WorktreesDependencies {
  // worktree を cwd にして Yuru が起動した terminal runtime を止める。
  stopTerminalRuntimes(worktreePath: string): Promise<void>;
  // worktree を削除した。その worktree に結びつく監視・検索・記録を片付ける。
  worktreeRemoved(worktreeId: string, worktreePath: string): void;
  // repo を、worktree の増減の監視に加える。
  watchRepo(repoPath: string): void;
  // repo と worktree の一覧が変わったことを画面に知らせる。
  notifyRepoListChanged(): void;
}

// repo と worktree の一覧・作成・削除・並び替え。
export class Worktrees {
  private readonly dependencies: WorktreesDependencies;

  constructor(dependencies: WorktreesDependencies) {
    this.dependencies = dependencies;
  }

  async listRepos() {
    return loadRepoList(undefined, loadMetadata(), getGitHubRepoSlug);
  }

  // 並び替えは renderer が持っている一覧の全 repo を順に送る。metadata 側の検証はせず、
  // 送られた順をそのまま書く。
  reorderRepos(repoIds: string[]): void {
    saveRepoOrder(repoIds);
    this.dependencies.notifyRepoListChanged();
  }

  // 並び替えは renderer が持っている一覧の全 task worktree を順に送る。書けなかった時は
  // 一覧が古かった時なので、error center には残さず renderer に取り直させる。
  async reorderTaskWorktrees(repoId: string, worktreePaths: string[]): Promise<Result<void>> {
    if (!(await saveTaskWorktreeOrder(repoId, worktreePaths))) {
      return fail({
        code: "unknown",
        message: "Worktrees changed while reordering. The new order was not saved.",
      });
    }
    this.dependencies.notifyRepoListChanged();
    return ok(undefined);
  }

  async create(repoPath: string, branchName: string): Promise<Result<CreatedTaskWorktree>> {
    return this.createWithGit(repoPath, branchName, (worktreePath) =>
      createWorktree(repoPath, worktreePath, branchName),
    );
  }

  async createForRepoPath(
    repoPath: string,
    branchName: string,
  ): Promise<Result<{ worktreePath: string; branchName: string }>> {
    const result = await this.create(repoPath, branchName);
    if (!result.ok) {
      return result;
    }
    // API callers cannot refresh the renderer after receiving the result. This
    // explicit push also covers a repo whose first task worktree was just
    // created, because its .git/worktrees watcher did not exist before creation.
    this.dependencies.notifyRepoListChanged();
    return ok({
      worktreePath: resolveTaskWorktreePath(repoPath, branchName),
      branchName,
    });
  }

  // 第 2 の worktree 作成方法。branch を HEAD から切る代わりに origin から取り込む。
  async createFromRemoteBranch(
    repoPath: string,
    branchName: string,
  ): Promise<Result<CreatedTaskWorktree>> {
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
  ): Promise<Result<CreatedTaskWorktree>> {
    const worktreeName = branchName.replace(/\//g, "-");
    const worktreePath = resolveTaskWorktreePath(repoPath, branchName);

    const repo = findRepoByPath(repoPath);
    if (!repo) {
      return failAndReport<CreatedTaskWorktree>({
        code: "unknown",
        message: `Repository "${repoPath}" is not registered in Yuru. Run \`yuru add <directory>\` first.`,
      });
    }

    if (fs.existsSync(worktreePath)) {
      return failAndReport<CreatedTaskWorktree>({
        code: "filesystem_failed",
        message: `Worktree "${worktreeName}" already exists`,
      });
    }
    if (await branchExists(repoPath, branchName)) {
      return failAndReport<CreatedTaskWorktree>({
        code: "git_failed",
        message: `Branch "${branchName}" already exists`,
      });
    }

    try {
      await runGitCreate(worktreePath);
    } catch (error) {
      return failAndReport<CreatedTaskWorktree>(toAppError(error, { command: "git" }));
    }
    upsertTaskWorktree(repo.id, worktreePath);
    this.dependencies.watchRepo(repoPath);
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
      return failAndReport<WorktreeRemovalPreparationOutcome>({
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

      await this.dependencies.stopTerminalRuntimes(worktree.worktreePath);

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
      return failAndReport<WorktreeRemovalPreparationOutcome>(toAppError(error));
    }
  }

  // ready 後のバックグラウンド削除。ここから確認ダイアログへ状態を戻すことはない。
  // 準備後に新しいプロセスや dirty が発生した場合は warning、その他の失敗は error center に
  // 記録し、renderer は一覧を再取得して再試行可能な状態へ戻す。
  async executeRemoval(worktreeId: string, force: boolean): Promise<Result<void>> {
    const worktree = await this.find(worktreeId);
    if (!worktree) {
      return failAndReport<void>({
        code: "unknown",
        message: "This worktree no longer exists.",
      });
    }

    try {
      await this.dependencies.stopTerminalRuntimes(worktree.worktreePath);
      const liveProcesses = await listLiveProcessesInWorktree(
        worktree.worktreePath,
        worktree.repoPath,
      );
      if (liveProcesses.length > 0) {
        return failAndWarn<void>({
          code: "unknown",
          message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
          detail: `${liveProcesses.length} process${
            liveProcesses.length === 1 ? "" : "es"
          } started using it after confirmation. Try removing it again.`,
        });
      }
    } catch (error) {
      return failAndReport<void>(toAppError(error));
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
        return failAndWarn<void>({
          code: "git_failed",
          message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
          detail: "It has uncommitted changes. Try removing it again.",
        });
      }
      return failAndReport<void>(toAppError(error, { command: "git" }));
    }

    removeTaskWorktreeByPath(worktree.worktreePath);
    // worktree ディレクトリが消えた以上、そこに紐づく監視・検索・記録はもう無効。
    // 消えたパスを指したまま残さないよう片付けてもらう。
    this.dependencies.worktreeRemoved(worktreeId, worktree.worktreePath);
    return ok(undefined);
  }

  async find(worktreeId: string): Promise<{
    repoId: string;
    repoPath: string;
    worktreePath: string;
    branch: string | null;
    headSha: string | null;
    locked: boolean;
  } | null> {
    for (const repo of loadRepos()) {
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
