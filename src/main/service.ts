import { shell } from "electron";
import { randomUUID } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { setTimeout as setTimeoutPromise } from "node:timers/promises";
import * as pty from "node-pty";
import {
  attachPrimarySessionByPath,
  detachPrimarySessionByPath,
  savePrimarySessionOrder,
  saveRepoOrder,
  findRepoByPath,
  loadMetadata,
  loadRepos,
  loadTaskWorktrees,
  removeTaskWorktreeByPath,
  upsertTaskWorktree,
} from "./repos/metadata.js";
import { removeFileReviews } from "./review/store.js";
import {
  addBookmarks,
  addImageBookmark as addStoredImageBookmark,
  loadAllBookmarks,
  loadBookmarks,
  removeBookmark as removeStoredBookmark,
  removeBookmarks as removeStoredBookmarks,
  updateBookmarkTitle,
  updateBookmarkTitles,
} from "./bookmarks/store.js";
import {
  bookmarkImagePath,
  deleteBookmarkImage,
  saveBookmarkImage,
  unsupportedImageMessage,
} from "./bookmarks/image.js";
import { resolveUrlTitle } from "./bookmarks/title.js";
import {
  getReviewState as loadReviewState,
  setFileReviewed as saveFileReviewed,
} from "./review/review-state.js";
import { loadRepoList } from "./repos/repo-list.js";
import {
  toPrimarySessionListItems,
  toSuggestedSessionListItems,
  type SessionDisplaySource,
} from "./repos/worktree-sessions.js";
import { loadStoredSessionPreview, loadSuggestedWorktreeSessions } from "./sessions/suggested.js";
import { toWorktreeId, toWorktreePath, toWorktreePathKey } from "./worktree-identity.js";
import {
  getGitBlame as loadGitBlame,
  getGitCommitMessage as loadGitCommitMessage,
} from "./infra/git/blame.js";
import { getFileDocument, getGitDiffDocument as loadGitDiffDocument } from "./infra/git/diff.js";
import { getCurrentBranch, getHeadSha, hasDotGit, isSupportedGitRepo } from "./infra/git/repo.js";
import { getGitPathStates as loadGitPathStates } from "./infra/git/status.js";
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
  type WorktreeInfo,
} from "./infra/git/worktree.js";
import {
  getPreviewDiffDocument as loadPreviewDiffDocument,
  getPreviewFileDocument,
} from "./preview/binary-preview.js";
import { hasLiveProcessInWorktree, listLiveProcessesInWorktree } from "./repos/process-check.js";
import {
  fetchCommitPullRequests,
  fetchGitHubItems,
  getGitHubRepoSlug,
  gitHubTargetKey,
  parseGitHubItemUrl,
  toVisiblePullRequest,
  type GitHubTarget,
} from "./github/github.js";
import { GitHubStatusMonitor } from "./github/status-monitor.js";
import {
  listAllFiles as listAllRepoFiles,
  listDirectory,
  readWorktreeFile as readRepoWorktreeFile,
  resolveHtmlPreviewEntry as resolveHtmlPreviewEntryPath,
  resolvePathTarget as resolvePathTargetFromRoot,
  writeFile as writeRepoFile,
} from "./files/files.js";
import { addRecentFile, loadRecentFiles } from "./files/recent-files.js";
import { resolvePathUnderRoot } from "./files/utils.js";
import {
  getAgent,
  exhaustedUntil,
  isRateLimitResetDue,
  nextResetDelayMs,
  type LaunchRequest,
  type PendingSession,
  type Agent,
  type WorktreeContext,
} from "./agents/index.js";
import {
  CODE_SEARCH_RESULT_LIMIT,
  createEmptyCodeSearchResult,
  isCodeSearchCancelledError,
  searchCode as runCodeSearch,
} from "./files/code-search.js";
import type {
  PendingTerminal,
  TerminalLaunchRequest,
  TerminalRuntimeKind,
  TerminalRuntimeInfo,
} from "./terminal/runtime.js";
import { FileTreeWatcher } from "./files/tree-watcher.js";
import type {
  SuggestedSessionListItem,
  WorktreeSessionSelection,
  AgentActivityState,
  SessionProvider,
  SuggestedWorktreeSession,
} from "../shared/sessions.js";
import type {
  WorktreeDetail,
  CreatedTaskWorktree,
  WorktreeProcessRef,
  WorktreeRemovalPreparationOutcome,
} from "../shared/worktrees.js";
import type { YuruMetadata } from "./repos/metadata.js";
import type { Result } from "../shared/ipc.js";
import type { AppError, AppErrorNotice } from "../shared/errors.js";
import type { Bookmark } from "../shared/bookmarks.js";
import type { FileTreeNode, PathTarget } from "../shared/files.js";
import type { GitDiffScope } from "../shared/changes.js";
import type { GitBlame, GitDiffDocument, PreviewDiffDocument } from "../shared/preview.js";
import type { GitReviewState } from "../shared/review.js";
import type { CodeSearchResult } from "../shared/search.js";
import type { GitHubPullRequest } from "../shared/github.js";
import type { RateLimitStop, ProviderPlanUsage } from "../shared/usage.js";
import { toSessionKey } from "./session-identity.js";
import { toAppError } from "./errors/app-error.js";
import { isErrnoException } from "./infra/errno.js";
import { exec } from "./infra/exec.js";
import { isExternalUrlProtocol } from "./external-url.js";
import {
  clearErrorNotices,
  dismissErrorNotice,
  listErrorNotices,
  recordAppError,
  recordAppWarning,
} from "./errors/center.js";
import { createTerminalEnv, type TerminalEnvOptions } from "./terminal/env.js";
import { deliverInitialInput } from "./terminal/initial-input.js";
import { isCursorPositionQuery, isCursorPositionReport } from "./terminal/cursor-position.js";
import { TerminalScreen } from "./terminal/screen.js";
import { createInteractiveShellLaunchCommand } from "./terminal/shell-launch.js";
import { findRepoByWorktreeId, findRepoByWorktreePath } from "./repos/find-repo.js";
import { saveTaskWorktreeOrder } from "./repos/worktree-order.js";
import {
  indexPrimaryWorktreePathsBySessionKey,
  indexTerminalRuntimeIdsByTaskWorktreePath,
  isUnresolvedProviderRuntime,
  resolveTerminalRuntimeTaskWorktreePath,
} from "./terminal/runtime-routing.js";

const STARTUP_OUTPUT_LIMIT = 4000;
// rate limit で断られたリクエストの続きを促す入力。直前のリクエストは agent 側の
// 記録に残っているので、何をするかは伝え直さない。
const RATE_LIMIT_RESUME_INPUT = "continue";
const ESCAPE = "\u001b";
const CLEAR_LINE = "\u0015";
// Esc で選択肢を閉じた後、TUI が入力欄を描き直すまでの待ち。実機で確かめた間隔。
const RESUME_KEY_SETTLE_MS = 2_500;

const OUTPUT_ACTIVE_GRACE_MS = 1500;
// Focus, resize, and keystrokes make the agent's TUI repaint. That repaint is
// real PTY output but a reaction to us poking the terminal, not the agent
// working. So output arriving this soon after we write/resize is ignored; only
// output the agent emits on its own (e.g. its spinner) counts as "working".
const OUTPUT_REACTION_WINDOW_MS = 1000;
const SESSION_MONITOR_INTERVAL_MS = 1000;
// On shutdown we SIGHUP every PTY and wait for node-pty to finish reaping the
// child before letting the process tear down; otherwise node-pty's native exit
// callback fires during environment cleanup and aborts. If a child ignores
// SIGHUP we escalate to SIGKILL after this grace period so quit can never hang.
const PTY_SHUTDOWN_GRACE_MS = 2000;
const WORKTREE_PROCESS_TERMINATION_GRACE_MS = 2000;
const WORKTREE_PROCESS_POLL_INTERVAL_MS = 100;
const ESCAPE_CHARACTER = String.fromCharCode(0x1b);
const ANSI_ESCAPE_PATTERN = new RegExp(`${ESCAPE_CHARACTER}\\[[0-9;]*[A-Za-z]`, "g");

function createTerminalRuntimeId(kind: TerminalRuntimeKind): string {
  return `${kind}:runtime:${randomUUID()}`;
}

interface WorktreeSessionResumeTarget {
  provider: SessionProvider;
  agentSessionId: string;
  cwd: string;
  project: string;
  repoPath: string;
  worktreeId: string;
}

function resolveTaskWorktreePath(repoPath: string, branchName: string): string {
  return path.join(repoPath, ".yuru", "worktrees", branchName.replace(/\//g, "-"));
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

function emptyWorktreeDetail(worktreeId: string): WorktreeDetail {
  return {
    worktreeId,
    primarySessions: [],
    activeTerminalRuntimeIds: [],
    githubPullRequest: null,
  };
}

function samePullRequest(a: GitHubPullRequest | null, b: GitHubPullRequest | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.number === b.number && a.state === b.state && a.isApproved === b.isApproved && a.url === b.url
  );
}

export interface YuruServiceEvents {
  fileTreeChanged(rootPath: string, relativePath: string): void;
  ptyData(terminalRuntimeId: string, data: string): void;
  terminalRuntimeExited(terminalRuntimeId: string): void;
  // worktree 1 件ぶんの表示状態が変わった。購読側は自分の worktreeId のものだけを見る。
  worktreeDetailChanged(detail: WorktreeDetail): void;
  rateLimitStopsChanged(stops: RateLimitStop[]): void;
  bookmarksChanged(worktreeId: string): void;
  // 解除時刻になった後、サイドバーに出す利用状況も取り直す。
  refreshPlanUsage(): void;
  repoListChanged(): void;
  refreshWorktreeWatcher(): Promise<void>;
  addWorktreeWatcherRepo(repoPath: string): void;
}

export type YuruServiceTerminalEnv = Pick<TerminalEnvOptions, "apiSocketPath" | "yuruCliPath">;

// Agent session ごとに「前回 renderer へ push した値」を覚えておき、変わった時だけ push する。
interface SessionMonitorState {
  activityState: AgentActivityState;
  preview: string | null;
  checkingPreview: boolean;
}

interface BookmarkTitleTarget {
  worktreePath: string;
  worktreeId: string;
}

function ok<T>(data: T): Result<T> {
  return {
    ok: true,
    data,
  };
}

function fail<T>(error: AppError): Result<T> {
  return {
    ok: false,
    error,
  };
}

// Files のツリーのルートは renderer から来る。相対パスだと main の cwd 基準で解決されてしまうので拒否する。
function assertAbsoluteTreeRoot(rootPath: string): void {
  if (!path.isAbsolute(rootPath)) {
    throw new Error("File tree root must be an absolute path");
  }
}

function isAppError(error: unknown): error is AppError {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const maybeError = error as { code?: unknown; message?: unknown };
  return typeof maybeError.code === "string" && typeof maybeError.message === "string";
}

function appendStartupOutput(existing: string, chunk: string): string {
  const combined = `${existing}${chunk}`;
  if (combined.length <= STARTUP_OUTPUT_LIMIT) {
    return combined;
  }
  return combined.slice(-STARTUP_OUTPUT_LIMIT);
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_PATTERN, "");
}

function summarizeStartupOutput(output: string): string | undefined {
  const cleaned = stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (cleaned.length === 0) {
    return undefined;
  }
  return cleaned.slice(-3).join(" ");
}

function startupExitDetail(output: string, exitCode: number, signal?: number): string | undefined {
  const summary = summarizeStartupOutput(output);
  if (summary) {
    return summary;
  }
  if (signal && signal > 0) {
    return `Process exited with signal ${signal}.`;
  }
  if (exitCode !== undefined && exitCode !== 0) {
    return `Process exited with code ${exitCode}.`;
  }
  return "Process exited immediately.";
}

function startupFailureMessage(
  pending: PendingTerminal,
  exitCode: number,
  signal?: number,
): AppError {
  const detail = startupExitDetail(pending.startupOutput, exitCode, signal);

  if (exitCode === 127) {
    return {
      code: "command_not_found",
      message: `${pending.launchLabel}. Yuru could not find a command needed to launch ${pending.command}.`,
      detail,
    };
  }

  if (exitCode === 126) {
    return {
      code: "command_failed",
      message: `${pending.launchLabel}. Yuru found ${pending.command}, but could not execute it.`,
      detail,
    };
  }

  return {
    code: "command_failed",
    message: `${pending.launchLabel}. ${pending.command} exited before startup finished.`,
    detail,
  };
}

// Resolves once node-pty has reaped the child and emitted "exit". SIGHUP first,
// then SIGKILL if the child outlives the grace period, so shutdown can wait for
// node-pty's native cleanup without ever hanging on a SIGHUP-ignoring child.
function killPtyAndWait(proc: pty.IPty): Promise<void> {
  return new Promise<void>((resolve) => {
    const killTimer = setTimeout(() => {
      proc.kill("SIGKILL");
    }, PTY_SHUTDOWN_GRACE_MS);
    const disposable = proc.onExit(() => {
      clearTimeout(killTimer);
      disposable.dispose();
      resolve();
    });
    proc.kill();
  });
}

function wait(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

export class YuruService {
  private readonly ptyProcesses = new Map<string, pty.IPty>();
  private readonly ptyScreens = new Map<string, TerminalScreen>();
  private readonly ptyAttachments = new Map<string, { ready: boolean; pendingChunks: string[] }>();
  private readonly terminalRuntimeLastOutputAt = new Map<string, number>();
  // rate limit で断られた所で止まっている runtime と、解除時に続きを実行する指定。
  private readonly rateLimitStops = new Map<string, RateLimitStop>();
  private rateLimitResetTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly terminalRuntimeLastInputAt = new Map<string, number>();
  private readonly sessionMonitorStates = new Map<string, SessionMonitorState>();
  private sessionMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private readonly pendingProcesses = new Set<pty.IPty>();
  private readonly terminalRuntimeMap = new Map<string, TerminalRuntimeInfo>();
  private readonly activatingSessionKeys = new Set<string>();
  private readonly activeCodeSearches = new Map<string, AbortController>();
  private readonly fileTreeWatcher: FileTreeWatcher;
  // worktree の PR バッジとブックマークのステータスは、同じ監視対象の集合として
  // 1 つのポーリングでまとめて最新に保つ。
  private readonly githubStatusMonitor: GitHubStatusMonitor;
  // 直前の tick で集めた「worktree と監視対象の対応」。listGitHubTargets が埋め、
  // toGitHubStatusUpdates が読む。
  private worktrees: readonly WorktreeTargets[] = [];
  // ポーリングが最後に確定させた worktree ごとの PR バッジ。表示状態を返す時に読み、
  // 変わった分だけを push するためにも使う。
  private readonly pullRequestByWorktreeId = new Map<string, GitHubPullRequest | null>();
  // worktree ごとに、最後に始めた表示状態の組み立ての番号。preview の読み取りを挟むため
  // 組み立ては非同期で、追い越された古い結果は push しない。
  private readonly worktreeDetailSequences = new Map<string, number>();

  constructor(
    private readonly events: YuruServiceEvents,
    private readonly terminalEnv: YuruServiceTerminalEnv,
  ) {
    this.fileTreeWatcher = new FileTreeWatcher((rootPath, relativePath) => {
      this.events.fileTreeChanged(rootPath, relativePath);
    });
    this.githubStatusMonitor = new GitHubStatusMonitor({
      listTargets: () => this.listGitHubTargets(),
      fetchItems: fetchGitHubItems,
      tickCompleted: (changedKeys) => this.applyGitHubStatusChanges(changedKeys),
    });
  }

  // ポーリングは Yuru のウィンドウがフォーカスされている間だけ動かす。
  startGitHubStatusPolling(): void {
    this.githubStatusMonitor.start();
  }

  stopGitHubStatusPolling(): void {
    this.githubStatusMonitor.stop();
  }

  // GitHub に聞くべき対象を集める。同時に、どの worktree のどの branch /
  // ブックマークがどの対象に対応するかの表を this.worktrees に残す。
  private async listGitHubTargets(): Promise<GitHubTarget[]> {
    const bookmarksByWorktreePath = loadAllBookmarks();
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

  // 変わった Issue / PR を worktree 単位の更新に翻訳して renderer へ届ける。
  // GitHub の title はブックマークにも書き戻す (GitHub 側のリネームに追従するため)。
  private applyGitHubStatusChanges(changedKeys: ReadonlySet<string>): void {
    const updates = this.toGitHubStatusUpdates(changedKeys);
    try {
      updateBookmarkTitles(updates.bookmarkTitles);
    } catch (error) {
      // bookmarks.json が読めなくても、ステータスの通知までは止めない。
      recordAppWarning(toAppError(error));
    }
    for (const worktreeId of updates.pullRequestWorktreeIds) {
      this.emitWorktreeDetail(worktreeId);
    }
    for (const worktreeId of updates.bookmarkWorktreeIds) {
      this.events.bookmarksChanged(worktreeId);
    }
  }

  // 直前に集めた対応表を読むだけ。GitHub にも git にも行かない。
  private toGitHubStatusUpdates(changedKeys: ReadonlySet<string>): GitHubStatusUpdates {
    const updates: GitHubStatusUpdates = {
      pullRequestWorktreeIds: [],
      bookmarkTitles: [],
      bookmarkWorktreeIds: [],
    };

    for (const worktree of this.worktrees) {
      // PR バッジは GitHub 側が同じでも、ローカルで commit して head が動くと
      // 見え方が変わる (merged PR が「この branch の PR」でなくなるなど)。なので
      // changedKeys ではなく、毎回可視性を計算し直して push 済みの値と比べる。
      if (worktree.branch) {
        const fetched = this.githubStatusMonitor.get(worktree.branch.target);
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
        const item = this.githubStatusMonitor.get(bookmark.target);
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

  async getRepos() {
    return loadRepoList(undefined, loadMetadata(), getGitHubRepoSlug);
  }

  // worktree 1 件ぶんの表示状態。Git には行かず、metadata と動いている runtime、
  // それに primary session の preview だけを読む。
  async getWorktreeDetail(worktreeId: string): Promise<WorktreeDetail> {
    const worktreePath = toWorktreePath(worktreeId);
    if (!worktreePath) {
      return emptyWorktreeDetail(worktreeId);
    }
    const worktreePathKey = toWorktreePathKey(worktreePath);
    const metadata = loadMetadata();
    const primarySessions =
      metadata.taskWorktrees.find(
        (taskWorktree) => toWorktreePathKey(taskWorktree.worktreePath) === worktreePathKey,
      )?.primarySessions ?? [];
    const source = await this.loadSessionDisplaySource(primarySessions);
    const activeTerminalRuntimeIds =
      indexTerminalRuntimeIdsByTaskWorktreePath(
        this.terminalRuntimeMap,
        indexPrimaryWorktreePathsBySessionKey(metadata.taskWorktrees),
      ).get(worktreePathKey) ?? [];
    return {
      worktreeId,
      primarySessions: toPrimarySessionListItems(
        primarySessions,
        this.getUnresolvedTerminalRuntimesByLaunchWorktreePath().get(worktreePathKey) ?? null,
        source,
      ),
      activeTerminalRuntimeIds: [...activeTerminalRuntimeIds],
      githubPullRequest: this.pullRequestByWorktreeId.get(worktreeId) ?? null,
    };
  }

  // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体を
  // 走査するため、一覧にも表示状態にも載せず、Terminal のホームが必要とした時だけ取る。
  async getSuggestedSessions(worktreeId: string): Promise<SuggestedSessionListItem[]> {
    const worktreePath = toWorktreePath(worktreeId);
    if (!worktreePath) {
      return [];
    }
    const worktreePathKey = toWorktreePathKey(worktreePath);
    const primarySessions =
      loadTaskWorktrees().find(
        (taskWorktree) => toWorktreePathKey(taskWorktree.worktreePath) === worktreePathKey,
      )?.primarySessions ?? [];
    const suggestedSessions =
      (await loadSuggestedWorktreeSessions([worktreePath])).get(worktreePath) ?? [];
    const source = await this.loadSessionDisplaySource(suggestedSessions);
    return toSuggestedSessionListItems(
      suggestedSessions,
      new Set(
        primarySessions.map((session) => toSessionKey(session.provider, session.agentSessionId)),
      ),
      source,
    );
  }

  // 更新のための再起動が止めてしまう作業があるか。動いている runtime の活動状態で決まる。
  hasWorkingSession(): boolean {
    for (const [terminalRuntimeId, runtime] of this.terminalRuntimeMap) {
      if (
        runtime.provider !== null &&
        this.resolveTerminalRuntimeActivityState(terminalRuntimeId) === "working"
      ) {
        return true;
      }
    }
    return false;
  }

  private async loadSessionDisplaySource(
    sessions: readonly { provider: SessionProvider; agentSessionId: string }[],
  ): Promise<SessionDisplaySource> {
    const previews = await Promise.all(
      sessions.map(async (session) => {
        const preview = await loadStoredSessionPreview(session.provider, session.agentSessionId);
        return [toSessionKey(session.provider, session.agentSessionId), preview ?? ""] as const;
      }),
    );
    return {
      terminalRuntimeIdsBySessionKey: this.getTerminalRuntimeIdsBySessionKey(),
      agentActivityStatesByTerminalRuntimeId: this.loadAgentActivityStatesByTerminalRuntimeId(),
      previewsBySessionKey: new Map(previews),
    };
  }

  // 表示状態の組み立ては preview の読み取りを挟むので、同じ worktree への連続した呼び出しが
  // 追い越し合いうる。最後に始めた組み立ての結果だけを push する。番号は worktree ごとに
  // 増え続ける (消して振り直すと、走り続けている古い組み立てと番号が一致して古い状態を
  // 最新として push してしまう)。
  private emitWorktreeDetail(worktreeId: string): void {
    const sequence = (this.worktreeDetailSequences.get(worktreeId) ?? 0) + 1;
    this.worktreeDetailSequences.set(worktreeId, sequence);
    void this.getWorktreeDetail(worktreeId)
      .then((detail) => {
        if (this.worktreeDetailSequences.get(worktreeId) === sequence) {
          this.events.worktreeDetailChanged(detail);
        }
      })
      .catch((error: unknown) => {
        recordAppWarning(toAppError(error));
      });
  }

  // runtime の状態が変わった時の push 先。primary link を持つ runtime はその primary の
  // worktree、持たない runtime は起動対象の worktree に出ている。
  private emitWorktreeDetailForRuntime(runtime: TerminalRuntimeInfo): void {
    const metadata = loadMetadata();
    const worktreePath = resolveTerminalRuntimeTaskWorktreePath(
      runtime,
      indexPrimaryWorktreePathsBySessionKey(metadata.taskWorktrees),
    );
    if (worktreePath) {
      this.emitWorktreeDetailForPath(worktreePath, metadata);
    }
  }

  private emitWorktreeDetailForPath(
    worktreePath: string,
    metadata: YuruMetadata = loadMetadata(),
  ): void {
    void this.findWorktreeIdForPath(worktreePath, metadata)
      .then((worktreeId) => {
        if (worktreeId) {
          this.emitWorktreeDetail(worktreeId);
        }
      })
      .catch((error: unknown) => {
        recordAppWarning(toAppError(error));
      });
  }

  // worktree path から表示上の worktree ID を引く。metadata に載っている repo と task
  // worktree で足りない時 (Yuru が知らない Git worktree で standalone terminal を開いた時)
  // だけ Git に聞く。provider session のある worktree は必ず metadata に載っているので、
  // 動作中セッションの更新でこの fallback には入らない。
  private async findWorktreeIdForPath(
    worktreePath: string,
    metadata: YuruMetadata,
  ): Promise<string | null> {
    const worktreePathKey = toWorktreePathKey(worktreePath);
    const repo = metadata.repos.find(
      (entry) => toWorktreePathKey(entry.repoPath) === worktreePathKey,
    );
    if (repo) {
      return toWorktreeId(repo.id, worktreePathKey);
    }
    const taskWorktree = metadata.taskWorktrees.find(
      (entry) => toWorktreePathKey(entry.worktreePath) === worktreePathKey,
    );
    if (taskWorktree) {
      return toWorktreeId(taskWorktree.repoId, worktreePathKey);
    }
    const owningRepo = await findRepoByWorktreePath(worktreePathKey, metadata.repos);
    return owningRepo ? toWorktreeId(owningRepo.id, worktreePathKey) : null;
  }

  // attach 登録から serialize 開始までを同期的に行うことで、attach 前に届いた出力は
  // 必ず復元スナップショットに、attach 後に届いた出力は必ず pendingChunks に入る。
  async attachPty(terminalRuntimeId: string): Promise<string> {
    this.ptyAttachments.set(terminalRuntimeId, {
      ready: false,
      pendingChunks: [],
    });
    const screen = this.ptyScreens.get(terminalRuntimeId);
    if (!screen) {
      return "";
    }
    return screen.serialize();
  }

  readyPty(terminalRuntimeId: string): string | null {
    const attachment = this.ptyAttachments.get(terminalRuntimeId);
    if (!attachment) {
      return null;
    }

    attachment.ready = true;
    const pendingChunk = attachment.pendingChunks.join("");
    attachment.pendingChunks = [];
    return pendingChunk || null;
  }

  detachPty(terminalRuntimeId: string): void {
    this.ptyAttachments.delete(terminalRuntimeId);
  }

  getErrors(): AppErrorNotice[] {
    return listErrorNotices();
  }

  dismissError(id: string): boolean {
    return dismissErrorNotice(id);
  }

  clearErrors(): boolean {
    return clearErrorNotices();
  }

  async resumePrimarySession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection>> {
    return this.resumePrimaryWorktreeSession(worktreeId, agentSessionKey);
  }

  // 並び替えは renderer が持っている一覧の全 repo を順に送る。metadata 側の検証はせず、
  // 送られた順をそのまま書く。
  reorderRepos(repoIds: string[]): void {
    saveRepoOrder(repoIds);
    this.events.repoListChanged();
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
    this.events.repoListChanged();
    return ok(undefined);
  }

  // 並び替えは renderer が持っているホームの全 primary session を順に送る。書けなかった時は
  // 一覧が古かった時なので、error center には残さず renderer に取り直させる。
  async reorderPrimarySessions(
    worktreeId: string,
    agentSessionKeys: string[],
  ): Promise<Result<void>> {
    const worktree = await this.findGitWorktree(worktreeId);
    if (!worktree || !savePrimarySessionOrder(worktree.worktreePath, agentSessionKeys)) {
      return fail({
        code: "unknown",
        message: "Sessions changed while reordering. The new order was not saved.",
      });
    }
    this.emitWorktreeDetail(worktreeId);
    return ok(undefined);
  }

  async resumeSuggestedSession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection>> {
    return this.resumeSuggestedWorktreeSession(worktreeId, agentSessionKey);
  }

  // primary session の strong link だけを外す。worktree・Git の変更・provider store の
  // session 履歴には触れない。active な terminal runtime を持つ間は外させない
  // (UI は inactive の時だけ detach を出すが、一覧が古い場合はここで拒否して error center に出す)。
  async detachPrimarySession(worktreeId: string, agentSessionKey: string): Promise<Result<void>> {
    const target = await this.findPrimarySessionResumeTarget(worktreeId, agentSessionKey);
    if (!target) {
      return this.failAndReport<void>({
        code: "unknown",
        message: "This primary session no longer exists.",
      });
    }

    const activeTerminalRuntimeId = this.getTerminalRuntimeIdsBySessionKey().get(agentSessionKey);
    if (activeTerminalRuntimeId && this.ptyProcesses.has(activeTerminalRuntimeId)) {
      return this.failAndReport<void>({
        code: "unknown",
        message: "This session is still running. Exit it in the terminal before detaching.",
      });
    }

    detachPrimarySessionByPath(target.project, {
      provider: target.provider,
      agentSessionId: target.agentSessionId,
    });
    this.emitWorktreeDetail(worktreeId);
    return ok(undefined);
  }

  async createSessionForWorktree(
    worktreeId: string,
    provider: SessionProvider,
    initialPrompt?: string,
    model?: string,
  ): Promise<Result<WorktreeSessionSelection>> {
    const worktree = await this.findGitWorktree(worktreeId);
    if (!worktree) {
      return this.failAndReport<WorktreeSessionSelection>({
        code: "unknown",
        message: "This worktree no longer exists.",
      });
    }

    const agent = getAgent(provider);
    let pending: PendingSession | null = null;
    try {
      upsertTaskWorktree(worktree.repoId, worktree.worktreePath);
      pending = this.launchPendingSession(
        agent,
        await agent.createWorktreeLaunch(
          this.createContextForExistingWorktree(worktree, initialPrompt, model),
        ),
        "Failed to create worktree session",
        worktree.repoPath,
      );
      const terminalRuntimeId = await this.startSession(agent, pending);
      pending.startupSettled = true;
      return ok({ worktreeId, terminalRuntimeId });
    } catch (error) {
      if (pending && !pending.exited) {
        pending.proc.kill();
      }
      const appError = toAppError(error, { command: agent.command });
      return pending?.startupFailureReported
        ? fail<WorktreeSessionSelection>(appError)
        : this.failAndReport<WorktreeSessionSelection>(appError);
    }
  }

  async createSessionForWorktreePath(
    worktreePath: string,
    provider: SessionProvider,
    initialPrompt?: string,
    model?: string,
  ): Promise<
    Result<{
      worktreePath: string;
      provider: SessionProvider;
      agentSessionId: string | null;
    }>
  > {
    let repo;
    try {
      repo = await findRepoByWorktreePath(worktreePath);
    } catch (error) {
      return this.failAndReport(toAppError(error, { command: "git" }));
    }
    if (!repo) {
      return this.failAndReport({
        code: "unknown",
        message: `Worktree "${worktreePath}" does not belong to a repository registered in Yuru.`,
      });
    }

    const resolvedWorktreePath = path.resolve(worktreePath);
    const result = await this.createSessionForWorktree(
      toWorktreeId(repo.id, resolvedWorktreePath),
      provider,
      initialPrompt,
      model,
    );
    if (!result.ok) {
      return result;
    }
    const agentSessionId =
      this.terminalRuntimeMap.get(result.data.terminalRuntimeId)?.agentSessionId ?? null;
    return ok({
      worktreePath: resolvedWorktreePath,
      provider,
      agentSessionId,
    });
  }

  async openWorktreeTerminal(worktreeId: string): Promise<Result<WorktreeSessionSelection>> {
    const worktree = await this.findGitWorktree(worktreeId);
    if (!worktree) {
      return this.failAndReport<WorktreeSessionSelection>({
        code: "unknown",
        message: "This worktree no longer exists.",
      });
    }

    const activeTerminalRuntimeId = this.findStandaloneTerminalRuntimeId(worktree.worktreePath);
    if (activeTerminalRuntimeId) {
      return ok({ worktreeId, terminalRuntimeId: activeTerminalRuntimeId });
    }

    let pending: PendingTerminal | null = null;
    try {
      pending = this.launchPendingTerminal({
        cwd: worktree.worktreePath,
        env: createTerminalEnv(process.env, {
          ...this.terminalEnv,
          repoPath: worktree.repoPath,
          worktreePath: worktree.worktreePath,
        }),
        launchLabel: "Failed to start terminal",
        runtimeKind: "standalone",
        worktreePath: worktree.worktreePath,
      });
      this.registerStandaloneTerminalRuntime(pending);
      pending.startupSettled = true;
      return ok({ worktreeId, terminalRuntimeId: pending.terminalRuntimeId });
    } catch (error) {
      if (pending && !pending.exited) {
        pending.proc.kill();
      }
      const appError = toAppError(error, { command: pending?.command });
      return pending?.startupFailureReported
        ? fail<WorktreeSessionSelection>(appError)
        : this.failAndReport<WorktreeSessionSelection>(appError);
    }
  }

  async killTerminalRuntime(terminalRuntimeId: string): Promise<void> {
    const proc = this.ptyProcesses.get(terminalRuntimeId);
    if (!proc) {
      return;
    }
    await killPtyAndWait(proc);
  }

  async createTaskWorktree(
    repoPath: string,
    branchName: string,
  ): Promise<Result<CreatedTaskWorktree>> {
    return this.createTaskWorktreeWithGit(repoPath, branchName, (worktreePath) =>
      createWorktree(repoPath, worktreePath, branchName),
    );
  }

  async createTaskWorktreeForRepoPath(
    repoPath: string,
    branchName: string,
  ): Promise<Result<{ worktreePath: string; branchName: string }>> {
    const result = await this.createTaskWorktree(repoPath, branchName);
    if (!result.ok) {
      return result;
    }
    // API callers cannot refresh the renderer after receiving the result. This
    // explicit push also covers a repo whose first task worktree was just
    // created, because its .git/worktrees watcher did not exist before creation.
    this.events.repoListChanged();
    return ok({
      worktreePath: resolveTaskWorktreePath(repoPath, branchName),
      branchName,
    });
  }

  // 第 2 の worktree 作成方法。branch を HEAD から切る代わりに origin から取り込む。
  async createTaskWorktreeFromRemoteBranch(
    repoPath: string,
    branchName: string,
  ): Promise<Result<CreatedTaskWorktree>> {
    return this.createTaskWorktreeWithGit(repoPath, branchName, async (worktreePath) => {
      await fetchOriginBranch(repoPath, branchName);
      await createWorktreeFromOriginBranch(repoPath, worktreePath, branchName);
    });
  }

  // 両方の作成方法で共通の、名前解決・事前チェック・作成後の登録。branch の作り方だけが違う。
  private async createTaskWorktreeWithGit(
    repoPath: string,
    branchName: string,
    runGitCreate: (worktreePath: string) => Promise<void>,
  ): Promise<Result<CreatedTaskWorktree>> {
    const worktreeName = branchName.replace(/\//g, "-");
    const worktreePath = resolveTaskWorktreePath(repoPath, branchName);

    const repo = findRepoByPath(repoPath);
    if (!repo) {
      return this.failAndReport<CreatedTaskWorktree>({
        code: "unknown",
        message: `Repository "${repoPath}" is not registered in Yuru. Run \`yuru add <directory>\` first.`,
      });
    }

    if (fs.existsSync(worktreePath)) {
      return this.failAndReport<CreatedTaskWorktree>({
        code: "filesystem_failed",
        message: `Worktree "${worktreeName}" already exists`,
      });
    }
    if (await branchExists(repoPath, branchName)) {
      return this.failAndReport<CreatedTaskWorktree>({
        code: "git_failed",
        message: `Branch "${branchName}" already exists`,
      });
    }

    try {
      await runGitCreate(worktreePath);
    } catch (error) {
      return this.failAndReport<CreatedTaskWorktree>(toAppError(error, { command: "git" }));
    }
    upsertTaskWorktree(repo.id, worktreePath);
    this.events.addWorktreeWatcherRepo(repoPath);
    return ok({ worktreeId: toWorktreeId(repo.id, worktreePath) });
  }

  // 確認ダイアログを閉じる前の削除準備。通常削除の初回だけ force が必要か先に確認し、
  // force が必要ならセッションを止める前に renderer へ返す。削除が承認された後は Yuru が
  // 起動したセッションを止め、それでも残ったプロセスに明示確認を取る。確認済みプロセスは
  // PID と command を照合してから SIGTERM を送り、全件の終了を確認して ready を返す。
  async prepareWorktreeRemoval(
    worktreeId: string,
    force: boolean,
    processesToStop?: WorktreeProcessRef[],
  ): Promise<Result<WorktreeRemovalPreparationOutcome>> {
    const worktree = await this.findGitWorktree(worktreeId);
    if (!worktree) {
      return this.failAndReport<WorktreeRemovalPreparationOutcome>({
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

      await this.stopTerminalRuntimesForWorktree(worktree.worktreePath);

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
      return this.failAndReport<WorktreeRemovalPreparationOutcome>(toAppError(error));
    }
  }

  // ready 後のバックグラウンド削除。ここから確認ダイアログへ状態を戻すことはない。
  // 準備後に新しいプロセスや dirty が発生した場合は warning、その他の失敗は error center に
  // 記録し、renderer は一覧を再取得して再試行可能な状態へ戻す。
  async executeWorktreeRemoval(worktreeId: string, force: boolean): Promise<Result<void>> {
    const worktree = await this.findGitWorktree(worktreeId);
    if (!worktree) {
      return this.failAndReport<void>({
        code: "unknown",
        message: "This worktree no longer exists.",
      });
    }

    try {
      await this.stopTerminalRuntimesForWorktree(worktree.worktreePath);
      const liveProcesses = await listLiveProcessesInWorktree(
        worktree.worktreePath,
        worktree.repoPath,
      );
      if (liveProcesses.length > 0) {
        return this.failAndWarn<void>({
          code: "unknown",
          message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
          detail: `${liveProcesses.length} process${
            liveProcesses.length === 1 ? "" : "es"
          } started using it after confirmation. Try removing it again.`,
        });
      }
    } catch (error) {
      return this.failAndReport<void>(toAppError(error));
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
        return this.failAndWarn<void>({
          code: "git_failed",
          message: `Could not remove worktree "${path.basename(worktree.worktreePath)}".`,
          detail: "It has uncommitted changes. Try removing it again.",
        });
      }
      return this.failAndReport<void>(toAppError(error, { command: "git" }));
    }

    // worktree ディレクトリが消えた以上、そこに紐づく file 監視と進行中の code 検索はもう無効。
    // 消えたパスを指したまま残さないようここで止める。
    this.cancelActiveCodeSearch(worktreeId);
    this.fileTreeWatcher.stopRoot(worktree.worktreePath);

    removeTaskWorktreeByPath(worktree.worktreePath);
    removeFileReviews(worktree.worktreePath);
    this.deleteRemovedBookmarkImages(removeStoredBookmarks(worktree.worktreePath));
    return ok(undefined);
  }

  async openExternal(url: string): Promise<void> {
    const parsedUrl = new URL(url);
    // 外部で開いてよいスキームか、ここで判断する。Markdown の mailto: のように対応しないリンクは開かない。
    if (!isExternalUrlProtocol(parsedUrl.protocol)) {
      return;
    }

    // chrome:// に OS の既定ハンドラはいないので、バンドル ID で Chrome を指定して開く。
    if (parsedUrl.protocol === "chrome:") {
      try {
        await exec("open", ["-b", "com.google.Chrome", parsedUrl.toString()], os.homedir());
      } catch (error) {
        // 失敗理由 (Chrome 未インストールなど) は環境に依るので、事実だけの文に
        // 内部メッセージを添えて出す。
        const detail = error instanceof Error ? error.message : String(error);
        throw new Error(`Failed to open Chrome. ${detail}`);
      }
      return;
    }
    await shell.openExternal(parsedUrl.toString());
  }

  async getGitPathStates(worktreeId: string) {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok([]);
    }
    try {
      return ok(await loadGitPathStates(workingRoot));
    } catch (error) {
      // 3 秒ポーリングで呼ばれるため、失敗は警告として記録しつつ Changes は空表示にする。
      recordAppWarning(toAppError(error, { command: "git" }));
      return ok([]);
    }
  }

  async getGitHeadSha(worktreeId: string) {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok(null);
    }
    return ok(await getHeadSha(workingRoot));
  }

  async getReviewState(worktreeId: string): Promise<Result<GitReviewState | null>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok(null);
    }
    try {
      return ok(await loadReviewState(workingRoot));
    } catch (error) {
      return this.failAndReport(toAppError(error, { command: "git" }));
    }
  }

  async setFileReviewed(
    worktreeId: string,
    filePath: string,
    scope: GitDiffScope | undefined,
    reviewed: boolean,
  ) {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    try {
      return ok(await saveFileReviewed(workingRoot, filePath, scope, reviewed));
    } catch (error) {
      return this.failAndReport<void>(toAppError(error, { command: "git" }));
    }
  }

  async getBookmarks(worktreeId: string): Promise<Result<Bookmark[]>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok([]);
    }
    try {
      return ok(loadBookmarks(workingRoot).map((bookmark) => this.toBookmarkView(bookmark)));
    } catch (error) {
      return this.failAndReport(toAppError(error));
    }
  }

  // 保存されている Bookmark に、main 側だけで分かる揮発値 (GitHub の状態、リネーム可否、
  // 画像の実体パス) を載せて renderer に渡す形にする。
  private toBookmarkView(bookmark: Bookmark): Bookmark {
    const target = parseGitHubItemUrl(bookmark.url);
    const fetched = target ? this.githubStatusMonitor.get(target) : null;
    const imagePath = bookmark.kind === "image" ? bookmarkImagePath(bookmark.url) : null;
    return {
      ...bookmark,
      ...(fetched ? { status: fetched.status } : {}),
      ...(imagePath ? { imagePath } : {}),
      renamable: !target,
    };
  }

  async removeBookmark(worktreeId: string, url: string) {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    try {
      const removed = removeStoredBookmark(workingRoot, url);
      this.deleteRemovedBookmarkImages(removed ? [removed] : []);
    } catch (error) {
      return this.failAndReport<void>(toAppError(error));
    }
    this.events.bookmarksChanged(worktreeId);
    return ok(undefined);
  }

  // ブックマークが一覧から消えたら、それが抱えていた実体ファイルも残さない。
  private deleteRemovedBookmarkImages(removed: readonly Bookmark[]): void {
    for (const bookmark of removed) {
      if (bookmark.kind === "image") {
        deleteBookmarkImage(bookmark.url);
      }
    }
  }

  async renameBookmark(worktreeId: string, url: string, title: string) {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "Bookmark title can't be empty.",
      });
    }
    if (parseGitHubItemUrl(url)) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "GitHub bookmarks follow the GitHub title and can't be renamed.",
        detail: url,
      });
    }
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    let changed: boolean;
    try {
      changed = updateBookmarkTitle(workingRoot, url, trimmedTitle);
    } catch (error) {
      return this.failAndReport<void>(toAppError(error));
    }
    if (changed) {
      this.events.bookmarksChanged(worktreeId);
    }
    return ok(undefined);
  }

  // ターミナルやメッセージ表示でクリックされた URL をブックマークに登録する。
  async addBookmark(worktreeId: string, url: string) {
    const parsedUrl = URL.canParse(url) ? new URL(url) : null;
    if (!parsedUrl || !isExternalUrlProtocol(parsedUrl.protocol)) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "Only http/https/chrome URLs can be bookmarked.",
        detail: url,
      });
    }
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    let added: Bookmark[];
    try {
      added = addBookmarks(workingRoot, [url]);
    } catch (error) {
      return this.failAndReport<void>(toAppError(error));
    }
    if (added.length === 0) {
      return ok(undefined);
    }
    this.events.bookmarksChanged(worktreeId);
    this.githubStatusMonitor.refresh();
    this.resolveBookmarkTitles({ worktreePath: workingRoot, worktreeId }, added);
    return ok(undefined);
  }

  // ブックマークの入力欄に貼り付けられた画像。実体をファイルに保存し、その file:// URL で登録する。
  async addImageBookmark(worktreeId: string, dataUrl: string) {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    let url: string | null;
    try {
      url = saveBookmarkImage(dataUrl);
    } catch (error) {
      return this.failAndReport<void>(toAppError(error));
    }
    if (!url) {
      return this.failAndReport<void>({
        code: "invalid_path",
        message: unsupportedImageMessage,
      });
    }
    try {
      addStoredImageBookmark(workingRoot, url, "Pasted image");
    } catch (error) {
      // 一覧に載らなかった画像をファイルだけ残さない。
      deleteBookmarkImage(url);
      return this.failAndReport<void>(toAppError(error));
    }
    this.events.bookmarksChanged(worktreeId);
    return ok(undefined);
  }

  private resolveBookmarkTitles(target: BookmarkTitleTarget, added: Bookmark[]): void {
    void Promise.all(
      added.map(async (bookmark) => {
        const title = await resolveUrlTitle(bookmark.url);
        if (!title) {
          return;
        }
        try {
          if (updateBookmarkTitle(target.worktreePath, bookmark.url, title)) {
            this.events.bookmarksChanged(target.worktreeId);
          }
        } catch (error) {
          recordAppWarning(toAppError(error));
        }
      }),
    );
  }

  async getGitDiffDocument(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<GitDiffDocument | null>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok(null);
    }
    try {
      // worktree 外のファイル (絶対パス) は git が絡まない。
      // 差分なしの単純表示にする (scope は来ない前提だが、来ても無視する)。
      if (path.isAbsolute(filePath)) {
        return ok(await getFileDocument(filePath));
      }
      return ok(await loadGitDiffDocument(workingRoot, filePath, scope));
    } catch (error) {
      // 外部ファイルの読み取り失敗 (EACCES 等) は git の失敗ではないのでラベルを分ける。
      // Result の失敗として返し、renderer の表示を Loading のままにしない。
      return this.failAndReport(
        toAppError(error, path.isAbsolute(filePath) ? undefined : { command: "git" }),
      );
    }
  }

  async getGitBlame(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<GitBlame | null>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    // worktree 外のファイル (絶対パス) は git の履歴を持たない。
    if (!workingRoot || path.isAbsolute(filePath)) {
      return ok(null);
    }
    try {
      return ok(await loadGitBlame(workingRoot, filePath, scope));
    } catch (error) {
      return this.failAndReport(toAppError(error, { command: "git" }));
    }
  }

  async getGitCommitMessage(worktreeId: string, oid: string): Promise<Result<string | null>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok(null);
    }
    try {
      return ok(await loadGitCommitMessage(workingRoot, oid));
    } catch (error) {
      return this.failAndReport(toAppError(error, { command: "git" }));
    }
  }

  async getCommitPullRequests(worktreeId: string, oid: string) {
    const worktree = await this.findGitWorktree(worktreeId);
    const repoSlug = worktree ? await getGitHubRepoSlug(worktree.repoPath) : null;
    if (!repoSlug) {
      return ok(null);
    }
    return ok(await fetchCommitPullRequests(repoSlug, oid));
  }

  async getPreviewDiffDocument(
    worktreeId: string,
    filePath: string,
    scope?: GitDiffScope,
  ): Promise<Result<PreviewDiffDocument | null>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok(null);
    }
    try {
      if (path.isAbsolute(filePath)) {
        return ok(await getPreviewFileDocument(filePath));
      }
      return ok(await loadPreviewDiffDocument(workingRoot, filePath, scope));
    } catch (error) {
      return this.failAndReport(
        toAppError(error, path.isAbsolute(filePath) ? undefined : { command: "git" }),
      );
    }
  }

  async listFiles(rootPath: string, relativePath: string): Promise<Result<FileTreeNode[] | null>> {
    try {
      assertAbsoluteTreeRoot(rootPath);
      return ok(await listDirectory(rootPath, relativePath));
    } catch (error) {
      return this.failAndReport(toAppError(error));
    }
  }

  async listAllFiles(worktreeId: string): Promise<Result<string[]>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return ok([] as string[]);
    }
    try {
      return ok(await listAllRepoFiles(workingRoot));
    } catch (error) {
      return this.failAndReport(toAppError(error, { command: "git" }));
    }
  }

  listRecentFiles(worktreeId: string): Result<string[]> {
    const repo = findRepoByWorktreeId(worktreeId);
    if (!repo) {
      return ok([] as string[]);
    }
    try {
      return ok(loadRecentFiles(repo.repoPath));
    } catch (error) {
      return this.failAndReport(toAppError(error));
    }
  }

  recordRecentFile(worktreeId: string, filePath: string): void {
    // 履歴は repo 単位で、worktree をまたいで同じ相対パスを指す。worktree の外を指す
    // 絶対パス (ターミナルのリンクから開いた場合) は他の worktree で開き直せないので残さない。
    if (path.isAbsolute(filePath)) {
      return;
    }
    const repo = findRepoByWorktreeId(worktreeId);
    if (!repo) {
      return;
    }
    addRecentFile(repo.repoPath, filePath);
  }

  async readWorktreeFile(worktreeId: string, filePath: string): Promise<Result<string | null>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return fail({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    try {
      return ok(await readRepoWorktreeFile(workingRoot, filePath));
    } catch (error) {
      return this.failAndReport(toAppError(error));
    }
  }

  async writeFile(worktreeId: string, filePath: string, content: string): Promise<Result<void>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return fail({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    try {
      await writeRepoFile(workingRoot, filePath, content);
      return ok(undefined);
    } catch (error) {
      // 編集中に削除された等で対象が無いのは想定内の競合。error center に出さず静かに失敗。
      if (isErrnoException(error) && error.code === "ENOENT") {
        return fail({ code: "filesystem_failed", message: "File no longer exists." });
      }
      return this.failAndReport(toAppError(error));
    }
  }

  async resolvePathTarget(worktreeId: string, targetPath: string): Promise<PathTarget | null> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return null;
    }
    return await resolvePathTargetFromRoot(workingRoot, targetPath);
  }

  // 右ペインのパス (worktree 内は worktree 基準の相対パス、外は絶対パス) の、絶対パスと相対パス。
  // worktree 外のファイルに相対パスは無い。worktree が無くなっていれば null。
  async resolveFilePaths(
    worktreeId: string,
    filePath: string,
  ): Promise<{ absolutePath: string; relativePath: string | null } | null> {
    if (path.isAbsolute(filePath)) {
      return { absolutePath: filePath, relativePath: null };
    }
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return null;
    }
    return { absolutePath: resolvePathUnderRoot(workingRoot, filePath), relativePath: filePath };
  }

  async resolveHtmlPreviewEntry(
    worktreeId: string,
    filePath: string,
  ): Promise<Result<{ root: string; path: string }>> {
    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return fail({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }
    const entry = await resolveHtmlPreviewEntryPath(workingRoot, filePath);
    if (!entry) {
      return fail({
        code: "invalid_path",
        message: "HTML preview file is no longer available.",
      });
    }
    return ok(entry);
  }

  syncFileWatchTargets(rootPath: string, relativePaths: string[]): void {
    assertAbsoluteTreeRoot(rootPath);
    this.fileTreeWatcher.sync(rootPath, relativePaths);
  }

  stopFileWatch(): void {
    this.fileTreeWatcher.stop();
  }

  async searchCode(worktreeId: string, query: string): Promise<Result<CodeSearchResult>> {
    this.cancelActiveCodeSearch(worktreeId);

    const workingRoot = await this.getWorkingRootForWorktree(worktreeId);
    if (!workingRoot) {
      return fail({
        code: "invalid_path",
        message: "Selected worktree is no longer available.",
      });
    }

    const controller = new AbortController();
    this.activeCodeSearches.set(worktreeId, controller);
    try {
      return ok(
        await runCodeSearch(workingRoot, query, {
          signal: controller.signal,
          limit: CODE_SEARCH_RESULT_LIMIT,
        }),
      );
    } catch (error) {
      if (isCodeSearchCancelledError(error)) {
        return ok(createEmptyCodeSearchResult(query, CODE_SEARCH_RESULT_LIMIT));
      }
      return fail(toAppError(error, { command: "rg" }));
    } finally {
      if (this.activeCodeSearches.get(worktreeId) === controller) {
        this.activeCodeSearches.delete(worktreeId);
      }
    }
  }

  cancelCodeSearch(worktreeId: string): void {
    this.cancelActiveCodeSearch(worktreeId);
  }

  ptyWrite(terminalRuntimeId: string, data: Uint8Array): void {
    const proc = this.ptyProcesses.get(terminalRuntimeId);
    if (proc) {
      proc.write(Buffer.from(data));
      // xterm の onData はキー入力だけでなく、TUI からの問い合わせに対する端末応答も
      // 流す。後者まで入力扱いすると、その直後の agent 出力を再描画として除外してしまう。
      if (!isCursorPositionReport(data)) {
        this.markTerminalRuntimeInput(terminalRuntimeId);
      }
    }
  }

  // どの session が rate limit で止まっているかを取り直す。停止を一度見つけた後は、
  // 利用率が下がっても解除とは見なさず、記録したリセット時刻まで待つ。
  async refreshRateLimitStops(usages: readonly ProviderPlanUsage[]): Promise<void> {
    const now = Date.now();
    const reset = this.takeRateLimitStopsPastReset(now);
    const resetIds = new Set(reset.map((stop) => stop.terminalRuntimeId));
    const resetsAtByProvider = new Map<SessionProvider, number | null>();
    for (const usage of usages) {
      if (usage.state !== "ok") {
        continue;
      }
      const until = exhaustedUntil(usage);
      // 過ぎたリセット時刻と 100% の組み合わせは、provider 側の表示が遅れている状態。
      // 古い停止を作り直さず、未来のリセットか時刻不明の停止だけを新規検出に使う。
      if (until !== undefined && !isRateLimitResetDue(until, now)) {
        resetsAtByProvider.set(usage.provider, until);
      }
    }

    // agent の記録を読んでいる間にも、チェック操作や解除タイマーで現在の停止記録は
    // 変わりうる。読み始めた時の値を書き戻さず、確認結果だけを後で差分反映する。
    const noLongerStopped = new Set(this.rateLimitStops.keys());
    const newStops: RateLimitStop[] = [];
    await Promise.all(
      [...this.terminalRuntimeMap].map(async ([terminalRuntimeId, runtime]) => {
        if (runtime.provider === null || runtime.agentSessionId === null) {
          return;
        }
        const previous = this.rateLimitStops.get(terminalRuntimeId);
        if (
          resetIds.has(terminalRuntimeId) ||
          (previous === undefined && !resetsAtByProvider.has(runtime.provider)) ||
          !this.ptyProcesses.has(terminalRuntimeId)
        ) {
          return;
        }
        const agent = getAgent(runtime.provider);
        if (!(await agent.isStoppedByRateLimit?.(runtime.agentSessionId))) {
          return;
        }
        if (previous !== undefined) {
          // Map 上の現在値には触れず、チェック中に入った指定をそのまま残す。
          noLongerStopped.delete(terminalRuntimeId);
          return;
        }
        newStops.push({
          terminalRuntimeId,
          provider: runtime.provider,
          resetsAt: resetsAtByProvider.get(runtime.provider) ?? null,
          continueWhenReset: false,
        });
      }),
    );

    for (const terminalRuntimeId of noLongerStopped) {
      this.rateLimitStops.delete(terminalRuntimeId);
    }
    for (const stop of newStops) {
      // 別の refresh が先に追加していた場合も、その現在値を上書きしない。
      if (!this.rateLimitStops.has(stop.terminalRuntimeId)) {
        this.rateLimitStops.set(stop.terminalRuntimeId, stop);
      }
    }
    this.events.rateLimitStopsChanged([...this.rateLimitStops.values()]);
    this.scheduleRateLimitReset();
    await Promise.all(
      reset
        .filter((stop) => stop.continueWhenReset)
        .map((stop) => this.sendRateLimitResumeInput(stop)),
    );
  }

  setContinueWhenRateLimitResets(terminalRuntimeId: string, continueWhenReset: boolean): void {
    const stop = this.rateLimitStops.get(terminalRuntimeId);
    if (
      !stop ||
      (continueWhenReset && stop.resetsAt === null) ||
      stop.continueWhenReset === continueWhenReset
    ) {
      return;
    }
    this.rateLimitStops.set(terminalRuntimeId, { ...stop, continueWhenReset });
    this.events.rateLimitStopsChanged([...this.rateLimitStops.values()]);
    this.scheduleRateLimitReset();
  }

  // 利用状況の取得とは別に、続きを待っている session の最初の解除時刻へタイマーを張る。
  // provider からその時刻に利用率を取得できなくても、時刻だけで解除処理を進める。
  private scheduleRateLimitReset(): void {
    if (this.rateLimitResetTimer !== null) {
      clearTimeout(this.rateLimitResetTimer);
      this.rateLimitResetTimer = null;
    }
    const delay = nextResetDelayMs(
      [...this.rateLimitStops.values()]
        .filter((stop) => stop.continueWhenReset)
        .map((stop) => stop.resetsAt),
      Date.now(),
    );
    if (delay === null) {
      return;
    }
    this.rateLimitResetTimer = setTimeout(() => {
      this.rateLimitResetTimer = null;
      void this.handleRateLimitResetTime();
    }, delay);
  }

  private async handleRateLimitResetTime(): Promise<void> {
    const reset = this.takeRateLimitStopsPastReset(Date.now());
    if (reset.length === 0) {
      this.scheduleRateLimitReset();
      return;
    }
    this.events.rateLimitStopsChanged([...this.rateLimitStops.values()]);
    this.scheduleRateLimitReset();
    this.events.refreshPlanUsage();
    await Promise.all(
      reset
        .filter((stop) => stop.continueWhenReset)
        .map((stop) => this.sendRateLimitResumeInput(stop)),
    );
  }

  // リセット時刻を過ぎた停止は、送信の成否にかかわらずここで外す。同じ session へ
  // 何度も送らず、指定していなかった session の古い表示も残さないため。
  private takeRateLimitStopsPastReset(now: number): RateLimitStop[] {
    const reset = [...this.rateLimitStops.values()].filter((stop) =>
      isRateLimitResetDue(stop.resetsAt, now),
    );
    for (const stop of reset) {
      this.rateLimitStops.delete(stop.terminalRuntimeId);
    }
    return reset;
  }

  // 選択肢が出ている可能性があるので、まず Esc で閉じてから送る。Esc はどの agent でも
  // キャンセル側にしか倒れず、承認はしない。Esc は入力欄を消さないので、人が打ちかけて
  // いた文字に続きが繋がらないよう Ctrl+U で消してから入力する。
  private async sendRateLimitResumeInput(stop: RateLimitStop): Promise<void> {
    const terminalRuntimeId = stop.terminalRuntimeId;
    const proc = this.ptyProcesses.get(terminalRuntimeId);
    const agentSessionId = this.terminalRuntimeMap.get(terminalRuntimeId)?.agentSessionId;
    if (!proc || !agentSessionId) {
      return;
    }
    // 止まっていることが分かったのは最後に記録を読んだ時点なので、その後に人が自分で
    // 続きを始めていることがある。動いているターンに Esc を送ると中断させてしまうため、
    // 送る直前に読み直して、まだ止まったままの時だけ送る。
    if (!(await getAgent(stop.provider).isStoppedByRateLimit?.(agentSessionId))) {
      return;
    }
    // 送った直後に PTY が死ぬこともあるので、書き込みのたびに生死を見る。
    const writer = {
      write: (data: string) => {
        if (this.ptyProcesses.has(terminalRuntimeId)) {
          proc.write(data);
        }
      },
    };
    this.markTerminalRuntimeInput(terminalRuntimeId);
    writer.write(ESCAPE);
    await setTimeoutPromise(RESUME_KEY_SETTLE_MS);
    writer.write(CLEAR_LINE);
    await setTimeoutPromise(RESUME_KEY_SETTLE_MS);
    await deliverInitialInput(writer, RATE_LIMIT_RESUME_INPUT);
  }

  ptyResize(terminalRuntimeId: string, cols: number, rows: number): void {
    const proc = this.ptyProcesses.get(terminalRuntimeId);
    const screen = this.ptyScreens.get(terminalRuntimeId);
    if (proc && screen) {
      proc.resize(cols, rows);
      screen.resize(cols, rows);
      this.markTerminalRuntimeInput(terminalRuntimeId);
    }
  }

  async stop(): Promise<void> {
    this.githubStatusMonitor.stop();
    this.fileTreeWatcher.stop();
    await this.killAllPty();
  }

  private failAndReport<T>(error: AppError): Result<T> {
    recordAppError(error);
    return fail(error);
  }

  private failAndWarn<T>(error: AppError): Result<T> {
    recordAppWarning(error);
    return fail(error);
  }

  private cancelActiveCodeSearch(worktreeId: string): void {
    const activeSearch = this.activeCodeSearches.get(worktreeId);
    if (!activeSearch) {
      return;
    }
    activeSearch.abort();
    this.activeCodeSearches.delete(worktreeId);
  }

  private getTerminalRuntimeIdsBySessionKey(): Map<string, string> {
    const idsByKey = new Map<string, string>();
    for (const [terminalRuntimeId, info] of this.terminalRuntimeMap) {
      if (info.provider !== null && info.agentSessionId !== null) {
        idsByKey.set(toSessionKey(info.provider, info.agentSessionId), terminalRuntimeId);
      }
    }
    return idsByKey;
  }

  private getUnresolvedTerminalRuntimesByLaunchWorktreePath(): Map<
    string,
    { provider: SessionProvider; terminalRuntimeId: string }
  > {
    const terminalRuntimesByWorktreePath = new Map<
      string,
      { provider: SessionProvider; terminalRuntimeId: string }
    >();
    for (const [terminalRuntimeId, info] of this.terminalRuntimeMap) {
      if (!isUnresolvedProviderRuntime(info)) {
        continue;
      }
      terminalRuntimesByWorktreePath.set(path.resolve(info.launchWorktreePath), {
        provider: info.provider,
        terminalRuntimeId,
      });
    }
    return terminalRuntimesByWorktreePath;
  }

  private launchPendingSession(
    agent: Agent,
    request: LaunchRequest,
    launchLabel: string,
    repoPath: string,
  ): PendingSession {
    const pendingTerminal = this.launchPendingTerminal(
      {
        cwd: request.cwd,
        env: createTerminalEnv(process.env, {
          ...this.terminalEnv,
          provider: agent.definition.id,
          repoPath,
          worktreePath: request.worktreePath,
        }),
        launchLabel,
        runtimeKind: agent.definition.id,
        startupCommand: {
          command: agent.command,
          args: request.args,
        },
        worktreePath: request.worktreePath,
      },
      () => {
        void this.events.refreshWorktreeWatcher();
      },
    );

    return Object.assign(pendingTerminal, {
      provider: agent.definition.id,
      agentSessionId: null,
      existingAgentSessionIds: request.existingAgentSessionIds ?? new Set<string>(),
      initialInput: request.initialInput ?? null,
      initialPrompt: request.initialPrompt ?? null,
    });
  }

  private launchPendingTerminal(
    request: TerminalLaunchRequest,
    onExit?: (pending: PendingTerminal) => void,
  ): PendingTerminal {
    const startedAt = Date.now();
    const terminalRuntimeId = createTerminalRuntimeId(request.runtimeKind);
    const launchCommand = createInteractiveShellLaunchCommand(request.env, request.startupCommand);
    const initialCols = 80;
    const initialRows = 24;
    const proc = pty.spawn(launchCommand.command, launchCommand.args, {
      name: "xterm-256color",
      cols: initialCols,
      rows: initialRows,
      cwd: request.cwd,
      env: request.env,
    });
    this.pendingProcesses.add(proc);
    const pending: PendingTerminal = {
      proc,
      command: request.startupCommand?.command ?? launchCommand.command,
      launchCwd: request.cwd,
      launchLabel: request.launchLabel,
      screen: new TerminalScreen(initialCols, initialRows),
      startupOutput: "",
      worktreePath: request.worktreePath,
      terminalRuntimeId,
      startedAt,
      exited: false,
      startupSettled: false,
      startupFailureReported: false,
    };

    setTimeout(() => {
      pending.startupSettled = true;
    }, 1500);

    proc.onData((data: string) => {
      pending.screen.write(data);
      if (!pending.startupSettled) {
        pending.startupOutput = appendStartupOutput(pending.startupOutput, data);
      }
      if (!this.ptyProcesses.has(pending.terminalRuntimeId)) {
        return;
      }
      if (
        !isCursorPositionQuery(data) &&
        !this.isTerminalRuntimeReacting(pending.terminalRuntimeId)
      ) {
        this.terminalRuntimeLastOutputAt.set(pending.terminalRuntimeId, Date.now());
      }
      const attachment = this.ptyAttachments.get(pending.terminalRuntimeId);
      if (!attachment) {
        return;
      }
      if (!attachment.ready) {
        attachment.pendingChunks.push(data);
        return;
      }
      this.events.ptyData(pending.terminalRuntimeId, data);
    });

    proc.onExit(({ exitCode, signal }) => {
      pending.exited = true;
      pending.exitCode = exitCode;
      pending.signal = signal;
      console.info("[Yuru] terminal process exited", {
        terminalRuntimeId: pending.terminalRuntimeId,
        command: pending.command,
        launchCwd: pending.launchCwd,
        worktreePath: pending.worktreePath,
        exitCode,
        signal,
        startupSettled: pending.startupSettled,
      });
      this.pendingProcesses.delete(proc);
      pending.screen.dispose();
      if (!pending.startupSettled && !pending.startupFailureReported) {
        pending.startupFailureReported = true;
        recordAppError(startupFailureMessage(pending, exitCode, signal));
      }
      if (!this.ptyProcesses.has(pending.terminalRuntimeId)) {
        return;
      }
      this.clearTerminalRuntimeState(pending.terminalRuntimeId);
      this.ptyProcesses.delete(pending.terminalRuntimeId);
      this.ptyScreens.delete(pending.terminalRuntimeId);
      this.ptyAttachments.delete(pending.terminalRuntimeId);
      const runtime = this.terminalRuntimeMap.get(pending.terminalRuntimeId);
      this.terminalRuntimeMap.delete(pending.terminalRuntimeId);
      this.events.terminalRuntimeExited(pending.terminalRuntimeId);
      // 消えた runtime がどの worktree に出ていたかは、消す前の情報からしか引けない。
      if (runtime) {
        this.emitWorktreeDetailForRuntime(runtime);
      }
      onExit?.(pending);
    });

    return pending;
  }

  private registerTerminalRuntime(pending: PendingSession, agentSessionId: string | null): void {
    pending.agentSessionId = agentSessionId;
    this.pendingProcesses.delete(pending.proc);
    this.ptyProcesses.set(pending.terminalRuntimeId, pending.proc);
    this.ptyScreens.set(pending.terminalRuntimeId, pending.screen);
    const runtime: TerminalRuntimeInfo = {
      provider: pending.provider,
      agentSessionId,
      launchWorktreePath: pending.worktreePath,
      startedAt: pending.startedAt,
    };
    this.terminalRuntimeMap.set(pending.terminalRuntimeId, runtime);
    this.emitWorktreeDetailForRuntime(runtime);
    this.ensureSessionMonitor();
  }

  private registerStandaloneTerminalRuntime(pending: PendingTerminal): void {
    this.pendingProcesses.delete(pending.proc);
    this.ptyProcesses.set(pending.terminalRuntimeId, pending.proc);
    this.ptyScreens.set(pending.terminalRuntimeId, pending.screen);
    const runtime: TerminalRuntimeInfo = {
      provider: null,
      agentSessionId: null,
      launchWorktreePath: pending.worktreePath,
      startedAt: pending.startedAt,
    };
    this.terminalRuntimeMap.set(pending.terminalRuntimeId, runtime);
    this.emitWorktreeDetailForRuntime(runtime);
  }

  // この task worktree に現在結びつく provider runtime / standalone terminal を止める。
  // kill すると pty の onExit が走り runtime の state も片付く。worktree 削除前に呼ぶことで、
  // Yuru 製プロセスを消してから生プロセスチェックにかけられる。
  private async stopTerminalRuntimesForWorktree(worktreePath: string): Promise<void> {
    const worktreePathKey = path.resolve(worktreePath);
    const primaryWorktreePathsBySessionKey =
      indexPrimaryWorktreePathsBySessionKey(loadTaskWorktrees());
    const procs: pty.IPty[] = [];
    for (const [terminalRuntimeId, info] of this.terminalRuntimeMap) {
      if (
        resolveTerminalRuntimeTaskWorktreePath(info, primaryWorktreePathsBySessionKey) !==
        worktreePathKey
      ) {
        continue;
      }
      const proc = this.ptyProcesses.get(terminalRuntimeId);
      if (proc) {
        procs.push(proc);
      }
    }
    await Promise.all(procs.map((proc) => killPtyAndWait(proc)));
  }

  private findStandaloneTerminalRuntimeId(worktreePath: string): string | null {
    const worktreePathKey = path.resolve(worktreePath);
    for (const [terminalRuntimeId, info] of this.terminalRuntimeMap) {
      if (info.provider || path.resolve(info.launchWorktreePath) !== worktreePathKey) {
        continue;
      }
      if (this.ptyProcesses.has(terminalRuntimeId)) {
        return terminalRuntimeId;
      }
    }
    return null;
  }

  private updateTerminalRuntimeAgentSessionId(
    terminalRuntimeId: string,
    agentSessionId: string,
  ): void {
    const runtime = this.terminalRuntimeMap.get(terminalRuntimeId);
    if (runtime && runtime.provider !== null) {
      this.terminalRuntimeMap.set(terminalRuntimeId, {
        ...runtime,
        agentSessionId,
      });
    }
  }

  private clearTerminalRuntimeState(terminalRuntimeId: string): void {
    this.terminalRuntimeLastOutputAt.delete(terminalRuntimeId);
    this.terminalRuntimeLastInputAt.delete(terminalRuntimeId);
    this.sessionMonitorStates.delete(terminalRuntimeId);
    if (this.rateLimitStops.delete(terminalRuntimeId)) {
      this.events.rateLimitStopsChanged([...this.rateLimitStops.values()]);
    }
  }

  private clearTerminalRuntimeStates(): void {
    this.terminalRuntimeLastOutputAt.clear();
    this.terminalRuntimeLastInputAt.clear();
    this.sessionMonitorStates.clear();
    this.rateLimitStops.clear();
    this.events.rateLimitStopsChanged([]);
    this.scheduleRateLimitReset();
    this.stopSessionMonitor();
  }

  private async resolveLazySessionId(
    agent: Agent,
    pending: PendingSession,
    terminalRuntimeId: string,
  ): Promise<void> {
    let agentSessionId: string;
    try {
      agentSessionId = await agent.waitForSessionId(pending);
    } catch (error) {
      // Exiting cancels initialization. A live process that fails to initialize
      // must report the failure and release its runtime, just like eager startup.
      if (!pending.exited) {
        pending.startupFailureReported = true;
        recordAppError(toAppError(error, { command: agent.command }));
        pending.proc.kill();
      }
      return;
    }
    if (pending.exited) {
      return;
    }
    pending.agentSessionId = agentSessionId;
    pending.startupSettled = true;
    if (!this.terminalRuntimeMap.has(terminalRuntimeId)) {
      return;
    }
    // 以降は session が動き出した後の登録処理。ここで失敗しても session 自体は使えるので、
    // 起動失敗として扱わない (kill しない)。
    try {
      // primary を先に attach し、runtime の ID 更新まで await を挟まない。一覧取得からは、
      // launch target 上の ID 未確定 runtime か、primary に結びついた既知 runtime の
      // どちらかとしてだけ観測される。
      attachPrimarySessionByPath(pending.worktreePath, {
        provider: pending.provider,
        agentSessionId,
        cwd: pending.launchCwd,
      });
      this.updateTerminalRuntimeAgentSessionId(terminalRuntimeId, agentSessionId);
      void this.deliverInitialPrompt(agent, pending);
      await this.events.refreshWorktreeWatcher();
      this.emitWorktreeDetailForPath(pending.worktreePath);
    } catch (error) {
      console.warn("[Yuru] failed to register the resolved session", {
        terminalRuntimeId,
        provider: pending.provider,
        agentSessionId,
        error,
      });
    }
  }

  private async killAllPty(): Promise<void> {
    const procs = [...this.ptyProcesses.values(), ...this.pendingProcesses.values()];
    this.ptyProcesses.clear();
    this.ptyAttachments.clear();
    this.pendingProcesses.clear();
    // screen の dispose は各 PTY の onExit で行われる。
    this.ptyScreens.clear();
    this.clearTerminalRuntimeStates();
    await Promise.all(procs.map((proc) => killPtyAndWait(proc)));
  }

  // Recent terminal output normally means the agent is working. A provider can
  // override that heuristic when its title or screen exposes an explicit state.
  private loadAgentActivityStatesByTerminalRuntimeId(): Map<string, AgentActivityState> {
    const states = new Map<string, AgentActivityState>();
    for (const [terminalRuntimeId, runtime] of this.terminalRuntimeMap) {
      if (!runtime.provider) {
        continue;
      }
      states.set(terminalRuntimeId, this.resolveTerminalRuntimeActivityState(terminalRuntimeId));
    }
    return states;
  }

  private resolveTerminalRuntimeActivityState(terminalRuntimeId: string): AgentActivityState {
    const runtime = this.terminalRuntimeMap.get(terminalRuntimeId);
    if (!runtime?.provider) {
      return "waiting";
    }
    const screen = this.ptyScreens.get(terminalRuntimeId);
    const detectedActivityState =
      getAgent(runtime.provider).detectActivityState?.(
        screen?.getTitle() ?? "",
        () => screen?.getVisibleText() ?? "",
      ) ?? null;
    if (detectedActivityState !== null) {
      return detectedActivityState;
    }
    return this.isTerminalRuntimeOutputActive(terminalRuntimeId) ? "working" : "waiting";
  }

  private isTerminalRuntimeOutputActive(terminalRuntimeId: string): boolean {
    const lastOutputAt = this.terminalRuntimeLastOutputAt.get(terminalRuntimeId);
    return lastOutputAt !== undefined && Date.now() - lastOutputAt < OUTPUT_ACTIVE_GRACE_MS;
  }

  private ensureSessionMonitor(): void {
    if (this.sessionMonitorTimer === null) {
      this.sessionMonitorTimer = setInterval(() => {
        this.handleSessionMonitorTick();
      }, SESSION_MONITOR_INTERVAL_MS);
    }
  }

  private stopSessionMonitor(): void {
    if (this.sessionMonitorTimer !== null) {
      clearInterval(this.sessionMonitorTimer);
      this.sessionMonitorTimer = null;
    }
  }

  // 動作中セッションの活動状態とプレビューを確認する。変化を見つけたら、その session が
  // 出ている worktree の表示状態を push する。renderer が取りに来るのは初期表示だけで、
  // 以降の更新はこの push で届く。
  private handleSessionMonitorTick(): void {
    let hasAgentRuntime = false;
    for (const [terminalRuntimeId, runtime] of this.terminalRuntimeMap) {
      if (!runtime.provider) {
        continue;
      }
      hasAgentRuntime = true;
      const state = this.getSessionMonitorState(terminalRuntimeId);
      const activityState = this.resolveTerminalRuntimeActivityState(terminalRuntimeId);
      const activityChanged = activityState !== state.activityState;
      if (activityChanged) {
        state.activityState = activityState;
        this.emitWorktreeDetailForRuntime(runtime);
      }
      // working 中はログが伸びるので毎 tick 確認する。working → waiting の遷移直後の
      // 1 回は、ターン終了時に書かれた最後のメッセージを取りこぼさないための確認。
      if (state.preview === null || activityState === "working" || activityChanged) {
        void this.checkSessionPreview(
          terminalRuntimeId,
          runtime.provider,
          runtime.agentSessionId ?? null,
          state,
        );
      }
    }
    if (!hasAgentRuntime) {
      this.stopSessionMonitor();
    }
  }

  private getSessionMonitorState(terminalRuntimeId: string): SessionMonitorState {
    const existing = this.sessionMonitorStates.get(terminalRuntimeId);
    if (existing) {
      return existing;
    }
    const state: SessionMonitorState = {
      activityState: "waiting",
      preview: null,
      checkingPreview: false,
    };
    this.sessionMonitorStates.set(terminalRuntimeId, state);
    return state;
  }

  private async checkSessionPreview(
    terminalRuntimeId: string,
    provider: SessionProvider,
    agentSessionId: string | null,
    state: SessionMonitorState,
  ): Promise<void> {
    if (!agentSessionId || state.checkingPreview) {
      return;
    }
    state.checkingPreview = true;
    try {
      const preview = (await loadStoredSessionPreview(provider, agentSessionId)) ?? "";
      if (preview === state.preview) {
        return;
      }
      state.preview = preview;
      const runtime = this.terminalRuntimeMap.get(terminalRuntimeId);
      if (runtime) {
        this.emitWorktreeDetailForRuntime(runtime);
      }
    } finally {
      state.checkingPreview = false;
    }
  }

  private markTerminalRuntimeInput(terminalRuntimeId: string): void {
    this.terminalRuntimeLastInputAt.set(terminalRuntimeId, Date.now());
  }

  // True while output is likely a repaint reacting to our own write/resize
  // rather than the agent working on its own.
  private isTerminalRuntimeReacting(terminalRuntimeId: string): boolean {
    const lastInputAt = this.terminalRuntimeLastInputAt.get(terminalRuntimeId);
    return lastInputAt !== undefined && Date.now() - lastInputAt < OUTPUT_REACTION_WINDOW_MS;
  }

  private async findPrimarySessionResumeTarget(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<WorktreeSessionResumeTarget | null> {
    const worktree = await this.findGitWorktree(worktreeId);
    if (!worktree) {
      return null;
    }
    const taskWorktree = loadTaskWorktrees().find(
      (entry) =>
        entry.repoId === worktree.repoId &&
        path.resolve(entry.worktreePath) === path.resolve(worktree.worktreePath),
    );
    if (!taskWorktree) {
      return null;
    }

    const primarySession = taskWorktree.primarySessions.find(
      (session) => toSessionKey(session.provider, session.agentSessionId) === agentSessionKey,
    );
    if (!primarySession) {
      return null;
    }

    return {
      provider: primarySession.provider,
      agentSessionId: primarySession.agentSessionId,
      // Entries written before cwd was recorded predate promote support and were
      // all created at the repo root, so fall back to it.
      cwd: primarySession.cwd ?? worktree.repoPath,
      project: taskWorktree.worktreePath,
      repoPath: worktree.repoPath,
      worktreeId,
    };
  }

  private async findSuggestedSession(
    worktreePath: string,
    agentSessionKey: string,
  ): Promise<SuggestedWorktreeSession | null> {
    const suggestedSessions = await loadSuggestedWorktreeSessions([worktreePath]);
    return (
      (suggestedSessions.get(worktreePath) ?? []).find(
        (session) => toSessionKey(session.provider, session.agentSessionId) === agentSessionKey,
      ) ?? null
    );
  }

  private async findGitWorktree(worktreeId: string): Promise<{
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

  private createContextForExistingWorktree(
    worktree: {
      repoPath: string;
      worktreePath: string;
      branch: string | null;
      headSha: string | null;
    },
    initialPrompt?: string,
    model?: string,
  ): WorktreeContext {
    const fallbackBranchName = worktree.headSha
      ? `detached @ ${worktree.headSha.slice(0, 7)}`
      : "no commits";
    return {
      repoPath: worktree.repoPath,
      worktreePath: worktree.worktreePath,
      worktreeName: path.basename(worktree.worktreePath),
      branchName: worktree.branch ?? fallbackBranchName,
      initialPrompt,
      model,
    };
  }

  // ポーリングでも呼ばれるので git は呼ばず、ID に入っているパスに .git があるかだけを確かめる。
  // 無ければ worktree が無くなったとみなして null。.git の無いディレクトリで git を走らせると、
  // 親をさかのぼって元の repo を拾ってしまう。
  private async getWorkingRootForWorktree(worktreeId: string): Promise<string | null> {
    const worktreePath = toWorktreePath(worktreeId);
    if (!worktreePath || !(await hasDotGit(worktreePath))) {
      return null;
    }
    return worktreePath;
  }

  private promotePrimarySession(
    worktree: { repoId: string; worktreePath: string },
    session: SuggestedWorktreeSession,
  ): void {
    // 昇格は、その session が別の worktree の primary だったならその link を外す。
    // 外された側のカードからも行が消えるので、両方の表示状態を押し直す。
    const previousWorktreePath = indexPrimaryWorktreePathsBySessionKey(loadTaskWorktrees()).get(
      toSessionKey(session.provider, session.agentSessionId),
    );
    upsertTaskWorktree(worktree.repoId, worktree.worktreePath);
    attachPrimarySessionByPath(worktree.worktreePath, {
      provider: session.provider,
      agentSessionId: session.agentSessionId,
      cwd: session.cwd,
    });
    this.emitWorktreeDetail(toWorktreeId(worktree.repoId, worktree.worktreePath));
    if (previousWorktreePath && previousWorktreePath !== toWorktreePathKey(worktree.worktreePath)) {
      this.emitWorktreeDetailForPath(previousWorktreePath);
    }
  }

  private async activateWorktreeSession(
    target: WorktreeSessionResumeTarget,
    options: { detachMissingPrimary: boolean },
  ): Promise<Result<string>> {
    const agentSessionKey = toSessionKey(target.provider, target.agentSessionId);
    if (this.activatingSessionKeys.has(agentSessionKey)) {
      return fail({
        code: "command_failed",
        message: "This session is already starting.",
      });
    }

    this.activatingSessionKeys.add(agentSessionKey);
    const agent = getAgent(target.provider);
    let pending: PendingSession | null = null;
    try {
      if (!(await agent.hasStoredSession(target.agentSessionId))) {
        if (options.detachMissingPrimary) {
          detachPrimarySessionByPath(target.project, {
            provider: target.provider,
            agentSessionId: target.agentSessionId,
          });
          this.emitWorktreeDetail(target.worktreeId);
        }
        return this.failAndReport<string>({
          code: "command_failed",
          message: "This session no longer exists.",
          detail: `${target.provider} session ${target.agentSessionId} was not found in saved conversations.`,
        });
      }

      pending = this.launchPendingSession(
        agent,
        await agent.createResumeLaunch(target),
        "Failed to resume session",
        target.repoPath,
      );
      this.registerTerminalRuntime(pending, target.agentSessionId);
      return ok(pending.terminalRuntimeId);
    } catch (error) {
      if (pending && !pending.exited) {
        pending.proc.kill();
      }
      const appError = isAppError(error) ? error : toAppError(error, { command: agent.command });
      return pending?.startupFailureReported
        ? fail<string>(appError)
        : this.failAndReport<string>(appError);
    } finally {
      this.activatingSessionKeys.delete(agentSessionKey);
    }
  }

  private async resumePrimaryWorktreeSession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection>> {
    const target = await this.findPrimarySessionResumeTarget(worktreeId, agentSessionKey);
    if (!target) {
      return this.failAndReport<WorktreeSessionSelection>({
        code: "unknown",
        message: "This primary session no longer exists.",
      });
    }

    const activeTerminalRuntimeId = this.getTerminalRuntimeIdsBySessionKey().get(agentSessionKey);
    if (activeTerminalRuntimeId && this.ptyProcesses.has(activeTerminalRuntimeId)) {
      return ok({ worktreeId, terminalRuntimeId: activeTerminalRuntimeId });
    }

    const result = await this.activateWorktreeSession(target, { detachMissingPrimary: true });
    if (result.ok) {
      return ok({ worktreeId, terminalRuntimeId: result.data });
    }
    return result;
  }

  private async resumeSuggestedWorktreeSession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection>> {
    const worktree = await this.findGitWorktree(worktreeId);
    if (!worktree) {
      return this.failAndReport<WorktreeSessionSelection>({
        code: "unknown",
        message: "This worktree no longer exists.",
      });
    }

    const suggestedSession = await this.findSuggestedSession(
      worktree.worktreePath,
      agentSessionKey,
    );
    if (!suggestedSession) {
      return this.failAndReport<WorktreeSessionSelection>({
        code: "unknown",
        message: "This suggested session no longer exists.",
      });
    }

    this.promotePrimarySession(worktree, suggestedSession);
    return this.resumePrimaryWorktreeSession(worktreeId, agentSessionKey);
  }

  private async deliverInitialPrompt(agent: Agent, pending: PendingSession): Promise<void> {
    const initialPrompt = pending.initialPrompt;
    if (pending.exited || initialPrompt === null) {
      return;
    }
    const agentSessionId = pending.agentSessionId;
    const hasRecordedInitialInput = agent.hasRecordedInitialInput;
    const verify =
      hasRecordedInitialInput && agentSessionId
        ? () => hasRecordedInitialInput(agentSessionId, initialPrompt)
        : undefined;
    // node-pty throws when writing to an exited process; guard each write.
    const writer = {
      write: (data: string) => {
        if (!pending.exited) {
          pending.proc.write(data);
        }
      },
    };
    this.markTerminalRuntimeInput(pending.terminalRuntimeId);
    try {
      const verified = await deliverInitialInput(writer, initialPrompt, { verify });
      if (verified) {
        return;
      }
      console.warn("[Yuru] initial input was not recorded by the provider", {
        terminalRuntimeId: pending.terminalRuntimeId,
        provider: pending.provider,
        agentSessionId,
      });
      recordAppWarning({
        code: "unknown",
        message: `The initial prompt may not have been delivered to the ${agent.definition.label} session.`,
        detail:
          "The session started without the requested first task. Confirm its conversation before relying on it, or send the prompt again.",
      });
    } catch (error) {
      console.warn("[Yuru] failed to deliver initial input", {
        terminalRuntimeId: pending.terminalRuntimeId,
        provider: pending.provider,
        error,
      });
    }
  }

  private async startSession(agent: Agent, pending: PendingSession): Promise<string> {
    const terminalRuntimeId = pending.terminalRuntimeId;

    if (agent.resolvesSessionIdLazily) {
      this.registerTerminalRuntime(pending, null);
      void this.resolveLazySessionId(agent, pending, terminalRuntimeId);
      return terminalRuntimeId;
    }

    const agentSessionId = await agent.waitForSessionId(pending);
    // runtime を既知 session として公開する前に primary を attach する。
    attachPrimarySessionByPath(pending.worktreePath, {
      provider: pending.provider,
      agentSessionId,
      cwd: pending.launchCwd,
    });
    this.registerTerminalRuntime(pending, agentSessionId);
    void this.deliverInitialPrompt(agent, pending);
    return terminalRuntimeId;
  }
}
