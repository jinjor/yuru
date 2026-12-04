import { randomUUID } from "crypto";
import path from "path";
import { setTimeout as setTimeoutPromise } from "node:timers/promises";
import {
  attachPrimarySessionByPath,
  detachPrimarySessionByPath,
  savePrimarySessionOrder,
  loadTaskWorktrees,
  removeTaskWorktreeByPath,
  upsertTaskWorktree,
} from "./primary-session-metadata.js";
import {
  cleanupStaleTaskWorktrees,
  type CleanupStaleTaskWorktreesResult,
} from "./task-worktree-cleanup.js";
import {
  toPrimarySessionListItems,
  toSuggestedSessionListItems,
  type SessionDisplaySource,
} from "./worktree-sessions.js";
import { loadStoredSessionPreview, loadSuggestedWorktreeSessions } from "./suggested.js";
import { applyPrimarySessionState } from "./suggested-state.js";
import { toWorktreeId, toWorktreePath, toWorktreePathKey } from "../../worktree-identity.js";
import type { Worktrees } from "../worktrees/index.js";
import type { PlanUsageMonitor } from "../usage/index.js";
import {
  type Agents,
  type LaunchRequest,
  type PendingSession,
  type Agent,
  type WorktreeContext,
} from "../agents/index.js";
import type {
  PendingProviderTerminal,
  PendingTerminal,
  TerminalLaunchRequest,
  TerminalRuntimeKind,
  TerminalRuntimeInfo,
} from "./terminal/runtime.js";
import type {
  SuggestedSessionListItem,
  WorktreeSessionSelection,
  AgentActivityState,
  SessionProvider,
  SuggestedWorktreeSession,
  WorktreeDetail,
} from "../../../shared/sessions.js";
import type { Result } from "../../../shared/result.js";
import type { AppError } from "../errors/index.js";
import { SESSION_PROVIDER_LABELS, type RateLimitStop } from "../../../shared/sessions.js";
import { toSessionKey } from "../../session-identity.js";
import { createTerminalEnv, type TerminalEnvOptions } from "./terminal/env.js";
import {
  hasTerminalControlCharacter,
  submitTerminalInput,
} from "../../infra/terminal/terminal-input.js";
import { isCursorPositionQuery, isCursorPositionReport } from "./terminal/cursor-position.js";
import { PtyTerminal } from "../../infra/terminal/pty-terminal.js";
import { createInteractiveShellLaunchCommand } from "./terminal/shell-launch.js";
import type { Repos } from "../repos/index.js";
import {
  indexPrimaryWorktreePathsBySessionKey,
  indexTerminalRuntimeIdsByTaskWorktreePath,
  isUnresolvedProviderRuntime,
  resolveTerminalRuntimeTaskWorktreePath,
} from "./terminal/runtime-routing.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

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

function emptyWorktreeDetail(worktreeId: string): WorktreeDetail {
  return {
    worktreeId,
    primarySessions: [],
    activeTerminalRuntimeIds: [],
  };
}

interface SessionsEvents {
  ptyData(terminalRuntimeId: string, data: string): void;
  terminalRuntimeExited(terminalRuntimeId: string): void;
  // worktree 1 件ぶんの表示状態が変わった。読み直した値を送り終えてから解決する。
  worktreeDetailChanged(worktreeId: string): Promise<void>;
  rateLimitStopsChanged(): void;
}

type SessionsTerminalEnv = Pick<TerminalEnvOptions, "apiSocketPath" | "yuruCliPath">;

// Agent session ごとに「前回 renderer へ push した値」を覚えておき、変わった時だけ push する。
interface SessionMonitorState {
  activityState: AgentActivityState;
  preview: string | null;
  checkingPreview: boolean;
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
function killPtyAndWait(ptyTerminal: PtyTerminal): Promise<void> {
  return new Promise<void>((resolve) => {
    const killTimer = setTimeout(() => {
      ptyTerminal.kill("SIGKILL");
    }, PTY_SHUTDOWN_GRACE_MS);
    const disposable = ptyTerminal.onExit(() => {
      clearTimeout(killTimer);
      disposable.dispose();
      resolve();
    });
    ptyTerminal.kill();
  });
}

// agent に渡すのは、自分の session ID を見つけるのに要る分だけ。
function toPendingSession(pending: PendingProviderTerminal): PendingSession {
  return {
    terminal: pending.ptyTerminal,
    pid: pending.ptyTerminal.getPid(),
    launchCwd: pending.launchCwd,
    worktreePath: pending.worktreePath,
    startedAt: pending.startedAt,
    existingAgentSessionIds: pending.existingAgentSessionIds,
    initialInput: pending.initialInput,
  };
}

// worktree に結びつく agent の session と、それを動かす terminal runtime。
export class Sessions {
  private readonly ptyTerminals = new Map<string, PtyTerminal>();
  private readonly ptyAttachments = new Map<string, { ready: boolean; pendingChunks: string[] }>();
  private readonly terminalRuntimeLastOutputAt = new Map<string, number>();
  // rate limit で断られた所で止まっている runtime と、解除時に続きを実行する指定。
  private readonly rateLimitStops = new Map<string, RateLimitStop>();
  private rateLimitResetTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly terminalRuntimeLastInputAt = new Map<string, number>();
  private readonly sessionMonitorStates = new Map<string, SessionMonitorState>();
  private sessionMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private readonly pendingPtyTerminals = new Set<PtyTerminal>();
  private readonly terminalRuntimeMap = new Map<string, TerminalRuntimeInfo>();
  private readonly activatingSessionKeys = new Set<string>();
  // 提案する session の走査の結果。agent store 全体の走査になるので、worktree と、その時点の
  // primary session の顔ぶれの組ごとに 1 回だけ走査する。
  private readonly suggestedSessionScans = new Map<string, Promise<SuggestedSessionListItem[]>>();

  private readonly events: SessionsEvents;
  private readonly terminalEnv: SessionsTerminalEnv;
  private readonly services: {
    repos: Repos;
    worktrees: Worktrees;
    planUsageMonitor: PlanUsageMonitor;
    agents: Agents;
    errors: Errors;
  };

  constructor(
    events: SessionsEvents,
    terminalEnv: SessionsTerminalEnv,
    services: {
      repos: Repos;
      worktrees: Worktrees;
      planUsageMonitor: PlanUsageMonitor;
      agents: Agents;
      errors: Errors;
    },
  ) {
    this.events = events;
    this.terminalEnv = terminalEnv;
    this.services = services;
  }

  // worktree 1 件ぶんの表示状態。Git には行かず、metadata と動いている runtime、
  // それに primary session の preview だけを読む。
  // rate limit で止まっている runtime の一覧。
  getRateLimitStops(): RateLimitStop[] {
    return [...this.rateLimitStops.values()];
  }

  async getWorktreeDetail(worktreeId: string): Promise<WorktreeDetail> {
    const worktreePath = toWorktreePath(worktreeId);
    if (!worktreePath) {
      return emptyWorktreeDetail(worktreeId);
    }
    const worktreePathKey = toWorktreePathKey(worktreePath);
    const taskWorktrees = loadTaskWorktrees();
    const primarySessions =
      taskWorktrees.find(
        (taskWorktree) => toWorktreePathKey(taskWorktree.worktreePath) === worktreePathKey,
      )?.primarySessions ?? [];
    const source = await this.loadSessionDisplaySource(primarySessions);
    const activeTerminalRuntimeIds =
      indexTerminalRuntimeIdsByTaskWorktreePath(
        this.terminalRuntimeMap,
        indexPrimaryWorktreePathsBySessionKey(taskWorktrees),
      ).get(worktreePathKey) ?? [];
    return {
      worktreeId,
      primarySessions: toPrimarySessionListItems(
        primarySessions,
        this.getUnresolvedTerminalRuntimesByLaunchWorktreePath().get(worktreePathKey) ?? null,
        source,
      ),
      activeTerminalRuntimeIds: [...activeTerminalRuntimeIds],
    };
  }

  // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体を
  // 走査するため、一覧にも表示状態にも載せず、Terminal のホームが必要とした時だけ取る。
  private async getSuggestedSessions(worktreeId: string): Promise<SuggestedSessionListItem[]> {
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
      (await loadSuggestedWorktreeSessions(this.services.agents, [worktreePath])).get(
        worktreePath,
      ) ?? [];
    const source = await this.loadSessionDisplaySource(suggestedSessions);
    return toSuggestedSessionListItems(
      suggestedSessions,
      new Set(
        primarySessions.map((session) => toSessionKey(session.provider, session.agentSessionId)),
      ),
      source,
    );
  }

  // 提案する session の一覧。走査は primarySessionKeys (その時点の primary session の key を
  // 改行でつないだもの) ごとに 1 回だけで、行の active・活動状態・preview は、その session が
  // primary になっている worktree の表示状態から写し直す。
  async suggestedSessions(
    worktreeId: string,
    primarySessionKeys: string,
  ): Promise<SuggestedSessionListItem[]> {
    const key = JSON.stringify([worktreeId, primarySessionKeys]);
    let scan = this.suggestedSessionScans.get(key);
    if (!scan) {
      // 走査の失敗は Errors に入れ、提案は無いものとして扱う。走査し直すのは顔ぶれが変わったときだけ。
      scan = this.getSuggestedSessions(worktreeId).catch((error: unknown) => {
        this.services.errors.recordAppError(this.services.errors.toAppError(error));
        return [];
      });
      this.suggestedSessionScans.set(key, scan);
    }
    const suggestedSessions = await scan;
    const suggestedSessionKeys = new Set(
      suggestedSessions.map((session) => session.agentSessionKey),
    );
    const primaryWorktreeIds = loadTaskWorktrees().flatMap((taskWorktree) =>
      taskWorktree.primarySessions.some((session) =>
        suggestedSessionKeys.has(toSessionKey(session.provider, session.agentSessionId)),
      )
        ? [toWorktreeId(taskWorktree.repoId, taskWorktree.worktreePath)]
        : [],
    );
    let patched = suggestedSessions;
    for (const primaryWorktreeId of primaryWorktreeIds) {
      patched = applyPrimarySessionState(
        patched,
        (await this.getWorktreeDetail(primaryWorktreeId)).primarySessions,
      );
    }
    return patched;
  }

  forgetSuggestedSessions(worktreeId: string, primarySessionKeys: string): void {
    this.suggestedSessionScans.delete(JSON.stringify([worktreeId, primarySessionKeys]));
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
        const preview = await loadStoredSessionPreview(
          this.services.agents,
          session.provider,
          session.agentSessionId,
        );
        return [toSessionKey(session.provider, session.agentSessionId), preview ?? ""] as const;
      }),
    );
    return {
      terminalRuntimeIdsBySessionKey: this.getTerminalRuntimeIdsBySessionKey(),
      agentActivityStatesByTerminalRuntimeId: this.loadAgentActivityStatesByTerminalRuntimeId(),
      previewsBySessionKey: new Map(previews),
    };
  }

  private emitWorktreeDetail(worktreeId: string): Promise<void> {
    return this.events.worktreeDetailChanged(worktreeId);
  }

  // renderer から頼まれた session の操作は、その worktree の表示状態を送り終えてから返す。
  // 返事を受けた renderer は、読み直しを待たずに操作の結果を表示できる。
  private async afterDetailSent<T>(worktreeId: string, result: T): Promise<T> {
    await this.emitWorktreeDetail(worktreeId);
    return result;
  }

  // runtime の状態が変わった時の push 先。primary link を持つ runtime はその primary の
  // worktree、持たない runtime は起動対象の worktree に出ている。
  private emitWorktreeDetailForRuntime(runtime: TerminalRuntimeInfo): void {
    const worktreePath = resolveTerminalRuntimeTaskWorktreePath(
      runtime,
      indexPrimaryWorktreePathsBySessionKey(loadTaskWorktrees()),
    );
    if (worktreePath) {
      this.emitWorktreeDetailForPath(worktreePath);
    }
  }

  private emitWorktreeDetailForPath(worktreePath: string): void {
    void this.findWorktreeIdForPath(worktreePath)
      .then((worktreeId) => {
        if (worktreeId) {
          void this.emitWorktreeDetail(worktreeId);
        }
      })
      .catch((error: unknown) => {
        this.services.errors.recordAppWarning(this.services.errors.toAppError(error));
      });
  }

  // worktree path から表示上の worktree ID を引く。metadata に載っている repo と task
  // worktree で足りない時 (Yuru が知らない Git worktree で standalone terminal を開いた時)
  // だけ Git に聞く。provider session のある worktree は必ず metadata に載っているので、
  // 動作中セッションの更新でこの fallback には入らない。
  private async findWorktreeIdForPath(worktreePath: string): Promise<string | null> {
    const worktreePathKey = toWorktreePathKey(worktreePath);
    const repos = this.services.repos.list();
    const repo = repos.find((entry) => toWorktreePathKey(entry.repoPath) === worktreePathKey);
    if (repo) {
      return toWorktreeId(repo.id, worktreePathKey);
    }
    const taskWorktree = loadTaskWorktrees().find(
      (entry) => toWorktreePathKey(entry.worktreePath) === worktreePathKey,
    );
    if (taskWorktree) {
      return toWorktreeId(taskWorktree.repoId, worktreePathKey);
    }
    const owningRepo = await this.services.repos.findByWorktreePath(worktreePathKey);
    return owningRepo ? toWorktreeId(owningRepo.id, worktreePathKey) : null;
  }

  // attach 登録から serialize 開始までを同期的に行うことで、attach 前に届いた出力は
  // 必ず復元スナップショットに、attach 後に届いた出力は必ず pendingChunks に入る。
  async attachPty(terminalRuntimeId: string): Promise<string> {
    this.ptyAttachments.set(terminalRuntimeId, {
      ready: false,
      pendingChunks: [],
    });
    const ptyTerminal = this.ptyTerminals.get(terminalRuntimeId);
    if (!ptyTerminal) {
      return "";
    }
    return ptyTerminal.serializeScreen();
  }

  // 端末の表示の準備ができた。それまでに溜まった出力をまとめて送る。
  readyPty(terminalRuntimeId: string): void {
    const attachment = this.ptyAttachments.get(terminalRuntimeId);
    if (!attachment) {
      return;
    }

    attachment.ready = true;
    const pendingChunk = attachment.pendingChunks.join("");
    attachment.pendingChunks = [];
    if (pendingChunk) {
      this.events.ptyData(terminalRuntimeId, pendingChunk);
    }
  }

  detachPty(terminalRuntimeId: string): void {
    this.ptyAttachments.delete(terminalRuntimeId);
  }

  async resumePrimarySession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection, { message: string; detail?: string }>> {
    return this.afterDetailSent(
      worktreeId,
      await this.resumePrimaryWorktreeSession(worktreeId, agentSessionKey),
    );
  }

  // 並び替えは renderer が持っているホームの全 primary session を順に送る。書けなかった時は
  // 一覧が古かった時なので、error center には残さない。renderer は今の並びに戻す。
  async reorderPrimarySessions(
    worktreeId: string,
    agentSessionKeys: string[],
  ): Promise<Result<void>> {
    const worktree = await this.services.worktrees.find(worktreeId);
    if (!worktree || !savePrimarySessionOrder(worktree.worktreePath, agentSessionKeys)) {
      return fail(null);
    }
    await this.emitWorktreeDetail(worktreeId);
    return ok(undefined);
  }

  async resumeSuggestedSession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection, { message: string; detail?: string }>> {
    return this.afterDetailSent(
      worktreeId,
      await this.resumeSuggestedWorktreeSession(worktreeId, agentSessionKey),
    );
  }

  // primary session の strong link だけを外す。worktree・Git の変更・provider store の
  // session 履歴には触れない。active な terminal runtime を持つ間は外させない
  // (UI は inactive の時だけ detach を出すが、一覧が古い場合はここで拒否して error center に出す)。
  async detachPrimarySession(worktreeId: string, agentSessionKey: string): Promise<Result<void>> {
    const target = await this.findPrimarySessionResumeTarget(worktreeId, agentSessionKey);
    if (!target) {
      return this.services.errors.failAndReport({
        code: "unknown",
        message: "This primary session no longer exists.",
      });
    }

    const activeTerminalRuntimeId = this.getTerminalRuntimeIdsBySessionKey().get(agentSessionKey);
    if (activeTerminalRuntimeId && this.ptyTerminals.has(activeTerminalRuntimeId)) {
      return this.services.errors.failAndReport({
        code: "unknown",
        message: "This session is still running. Exit it in the terminal before detaching.",
      });
    }

    detachPrimarySessionByPath(target.project, {
      provider: target.provider,
      agentSessionId: target.agentSessionId,
    });
    await this.emitWorktreeDetail(worktreeId);
    return ok(undefined);
  }

  // worktree が消えた。その worktree との primary session の結びつきを消す。同じ path に
  // 後から作った worktree に、前の session が出てこないようにする。
  removeWorktree(worktreePath: string): void {
    removeTaskWorktreeByPath(worktreePath);
  }

  // 起動時の掃除。登録されている repo の worktree を Git に聞き、もう無い worktree と
  // 登録されていない repo の primary session の記録を消す。
  cleanupStaleTaskWorktrees(): Promise<CleanupStaleTaskWorktreesResult> {
    return cleanupStaleTaskWorktrees(this.services.repos.list());
  }

  async createSessionForWorktree(
    worktreeId: string,
    provider: SessionProvider,
    initialPrompt?: string,
    model?: string,
  ): Promise<Result<WorktreeSessionSelection, { message: string; detail?: string }>> {
    return this.afterDetailSent(
      worktreeId,
      await this.createWorktreeSession(worktreeId, provider, initialPrompt, model),
    );
  }

  private async createWorktreeSession(
    worktreeId: string,
    provider: SessionProvider,
    initialPrompt?: string,
    model?: string,
  ): Promise<Result<WorktreeSessionSelection, AppError>> {
    const worktree = await this.services.worktrees.find(worktreeId);
    if (!worktree) {
      const appError: AppError = {
        code: "unknown",
        message: "This worktree no longer exists.",
      };
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }

    const agent = this.services.agents.get(provider);
    let pending: PendingProviderTerminal | null = null;
    try {
      upsertTaskWorktree(worktree.repoId, worktree.worktreePath);
      pending = this.launchPendingProviderTerminal(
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
      if (pending && !pending.ptyTerminal.hasExited()) {
        pending.ptyTerminal.kill();
      }
      const appError = this.services.errors.toAppError(error, { command: agent.command });
      if (!pending?.startupFailureReported) {
        this.services.errors.recordAppError(appError);
      }
      return fail(appError);
    }
  }

  async createSessionForWorktreePath(
    worktreePath: string,
    provider: SessionProvider,
    initialPrompt?: string,
    model?: string,
  ): Promise<
    Result<
      {
        worktreePath: string;
        provider: SessionProvider;
        agentSessionId: string | null;
      },
      { message: string }
    >
  > {
    let repo;
    try {
      repo = await this.services.repos.findByWorktreePath(worktreePath);
    } catch (error) {
      const appError = this.services.errors.toAppError(error, { command: "git" });
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }
    if (!repo) {
      const appError: AppError = {
        code: "unknown",
        message: `Worktree "${worktreePath}" does not belong to a repository registered in Yuru.`,
      };
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }

    const resolvedWorktreePath = path.resolve(worktreePath);
    const worktreeId = toWorktreeId(repo.id, resolvedWorktreePath);
    const result = await this.afterDetailSent(
      worktreeId,
      await this.createWorktreeSession(worktreeId, provider, initialPrompt, model),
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

  async openWorktreeTerminal(
    worktreeId: string,
  ): Promise<Result<WorktreeSessionSelection, { message: string; detail?: string }>> {
    return this.afterDetailSent(worktreeId, await this.openStandaloneTerminal(worktreeId));
  }

  private async openStandaloneTerminal(
    worktreeId: string,
  ): Promise<Result<WorktreeSessionSelection, AppError>> {
    const worktree = await this.services.worktrees.find(worktreeId);
    if (!worktree) {
      const appError: AppError = {
        code: "unknown",
        message: "This worktree no longer exists.",
      };
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }

    const activeTerminalRuntimeId = this.findStandaloneTerminalRuntimeId(worktree.worktreePath);
    if (activeTerminalRuntimeId) {
      return ok({ worktreeId, terminalRuntimeId: activeTerminalRuntimeId });
    }

    let pending: PendingTerminal | null = null;
    try {
      pending = this.launchPendingTerminal({
        cwd: worktree.worktreePath,
        env: createTerminalEnv(process.env, this.services.agents.list(), {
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
      if (pending && !pending.ptyTerminal.hasExited()) {
        pending.ptyTerminal.kill();
      }
      const appError = this.services.errors.toAppError(error, { command: pending?.command });
      if (!pending?.startupFailureReported) {
        this.services.errors.recordAppError(appError);
      }
      return fail(appError);
    }
  }

  async killTerminalRuntime(terminalRuntimeId: string): Promise<void> {
    const ptyTerminal = this.ptyTerminals.get(terminalRuntimeId);
    if (!ptyTerminal) {
      return;
    }
    await killPtyAndWait(ptyTerminal);
  }

  ptyWrite(terminalRuntimeId: string, data: Uint8Array): void {
    const ptyTerminal = this.ptyTerminals.get(terminalRuntimeId);
    if (ptyTerminal) {
      ptyTerminal.write(Buffer.from(data));
      // xterm の onData はキー入力だけでなく、TUI からの問い合わせに対する端末応答も
      // 流す。後者まで入力扱いすると、その直後の agent 出力を再描画として除外してしまう。
      if (!isCursorPositionReport(data)) {
        this.markTerminalRuntimeInput(terminalRuntimeId);
      }
    }
  }

  // どの session が rate limit で止まっているかを、最後に取れた利用状況で取り直す。停止を
  // 一度見つけた後は、利用率が下がっても解除とは見なさず、記録したリセット時刻まで待つ。
  private async refreshRateLimitStops(): Promise<void> {
    const usages = this.services.planUsageMonitor.getPlanUsages();
    const now = Date.now();
    const reset = this.takeRateLimitStopsPastReset(now);
    const resetIds = new Set(reset.map((stop) => stop.terminalRuntimeId));
    const resetsAtByProvider = new Map<SessionProvider, number | null>();
    for (const usage of usages) {
      if (usage.state !== "ok") {
        continue;
      }
      const until = this.services.agents.exhaustedUntil(usage);
      // 過ぎたリセット時刻と 100% の組み合わせは、provider 側の表示が遅れている状態。
      // 古い停止を作り直さず、未来のリセットか時刻不明の停止だけを新規検出に使う。
      if (until !== undefined && !this.services.agents.isRateLimitResetDue(until, now)) {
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
          !this.ptyTerminals.has(terminalRuntimeId)
        ) {
          return;
        }
        const agent = this.services.agents.get(runtime.provider);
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
    this.events.rateLimitStopsChanged();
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
    this.events.rateLimitStopsChanged();
    this.scheduleRateLimitReset();
  }

  // 利用状況の取得とは別に、続きを待っている session の最初の解除時刻へタイマーを張る。
  // provider からその時刻に利用率を取得できなくても、時刻だけで解除処理を進める。
  private scheduleRateLimitReset(): void {
    if (this.rateLimitResetTimer !== null) {
      clearTimeout(this.rateLimitResetTimer);
      this.rateLimitResetTimer = null;
    }
    const delay = this.services.agents.nextResetDelayMs(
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
    this.events.rateLimitStopsChanged();
    this.scheduleRateLimitReset();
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
      this.services.agents.isRateLimitResetDue(stop.resetsAt, now),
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
    const ptyTerminal = this.ptyTerminals.get(terminalRuntimeId);
    const agentSessionId = this.terminalRuntimeMap.get(terminalRuntimeId)?.agentSessionId;
    if (!ptyTerminal || !agentSessionId) {
      return;
    }
    // 止まっていることが分かったのは最後に記録を読んだ時点なので、その後に人が自分で
    // 続きを始めていることがある。動いているターンに Esc を送ると中断させてしまうため、
    // 送る直前に読み直して、まだ止まったままの時だけ送る。
    if (!(await this.services.agents.get(stop.provider).isStoppedByRateLimit?.(agentSessionId))) {
      return;
    }
    // 送った直後に PTY が死ぬこともあるので、書き込みのたびに生死を見る。
    const writer = {
      write: (data: string) => {
        if (this.ptyTerminals.has(terminalRuntimeId)) {
          ptyTerminal.write(data);
        }
      },
    };
    this.markTerminalRuntimeInput(terminalRuntimeId);
    writer.write(ESCAPE);
    await setTimeoutPromise(RESUME_KEY_SETTLE_MS);
    writer.write(CLEAR_LINE);
    await setTimeoutPromise(RESUME_KEY_SETTLE_MS);
    await submitTerminalInput(writer, RATE_LIMIT_RESUME_INPUT);
  }

  ptyResize(terminalRuntimeId: string, cols: number, rows: number): void {
    const ptyTerminal = this.ptyTerminals.get(terminalRuntimeId);
    if (ptyTerminal) {
      ptyTerminal.resize(cols, rows);
      this.markTerminalRuntimeInput(terminalRuntimeId);
    }
  }

  async stop(): Promise<void> {
    await this.killAllPty();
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

  private launchPendingProviderTerminal(
    agent: Agent,
    request: LaunchRequest,
    launchLabel: string,
    repoPath: string,
  ): PendingProviderTerminal {
    // 起動要求に入っている作業内容は、起動後にここで端末に打ち込む。打ち込めない文字を
    // 含むなら、起動する前に断る。
    if (request.initialPrompt !== undefined && hasTerminalControlCharacter(request.initialPrompt)) {
      throw new Error(
        "Initial prompts sent through a terminal may contain tabs and line feeds, but no other terminal control characters.",
      );
    }
    const pendingTerminal = this.launchPendingTerminal({
      cwd: request.cwd,
      env: createTerminalEnv(process.env, this.services.agents.list(), {
        ...this.terminalEnv,
        repoPath,
        worktreePath: request.worktreePath,
      }),
      launchLabel,
      runtimeKind: agent.id,
      startupCommand: {
        command: agent.command,
        args: request.args,
      },
      worktreePath: request.worktreePath,
    });

    return Object.assign(pendingTerminal, {
      provider: agent.id,
      agentSessionId: null,
      existingAgentSessionIds: request.existingAgentSessionIds ?? new Set<string>(),
      initialInput: request.initialInput ?? null,
      initialPrompt: request.initialPrompt ?? null,
    });
  }

  private launchPendingTerminal(request: TerminalLaunchRequest): PendingTerminal {
    const startedAt = Date.now();
    const terminalRuntimeId = createTerminalRuntimeId(request.runtimeKind);
    const launchCommand = createInteractiveShellLaunchCommand(request.env, request.startupCommand);
    const ptyTerminal = new PtyTerminal(launchCommand.command, launchCommand.args, {
      cwd: request.cwd,
      env: request.env,
      cols: 80,
      rows: 24,
    });
    this.pendingPtyTerminals.add(ptyTerminal);
    const pending: PendingTerminal = {
      ptyTerminal,
      command: request.startupCommand?.command ?? launchCommand.command,
      launchCwd: request.cwd,
      launchLabel: request.launchLabel,
      startupOutput: "",
      worktreePath: request.worktreePath,
      terminalRuntimeId,
      startedAt,
      startupSettled: false,
      startupFailureReported: false,
    };

    setTimeout(() => {
      pending.startupSettled = true;
    }, 1500);

    ptyTerminal.onData((data: string) => {
      if (!pending.startupSettled) {
        pending.startupOutput = appendStartupOutput(pending.startupOutput, data);
      }
      if (!this.ptyTerminals.has(pending.terminalRuntimeId)) {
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

    ptyTerminal.onExit(({ exitCode, signal }) => {
      console.info("[Yuru] terminal process exited", {
        terminalRuntimeId: pending.terminalRuntimeId,
        command: pending.command,
        launchCwd: pending.launchCwd,
        worktreePath: pending.worktreePath,
        exitCode,
        signal,
        startupSettled: pending.startupSettled,
      });
      this.pendingPtyTerminals.delete(ptyTerminal);
      if (!pending.startupSettled && !pending.startupFailureReported) {
        pending.startupFailureReported = true;
        this.services.errors.recordAppError(startupFailureMessage(pending, exitCode, signal));
      }
      if (!this.ptyTerminals.has(pending.terminalRuntimeId)) {
        return;
      }
      this.clearTerminalRuntimeState(pending.terminalRuntimeId);
      this.ptyTerminals.delete(pending.terminalRuntimeId);
      this.ptyAttachments.delete(pending.terminalRuntimeId);
      const runtime = this.terminalRuntimeMap.get(pending.terminalRuntimeId);
      this.terminalRuntimeMap.delete(pending.terminalRuntimeId);
      this.events.terminalRuntimeExited(pending.terminalRuntimeId);
      // 消えた runtime がどの worktree に出ていたかは、消す前の情報からしか引けない。
      if (runtime) {
        this.emitWorktreeDetailForRuntime(runtime);
      }
    });

    return pending;
  }

  private registerTerminalRuntime(
    pending: PendingProviderTerminal,
    agentSessionId: string | null,
  ): void {
    pending.agentSessionId = agentSessionId;
    this.pendingPtyTerminals.delete(pending.ptyTerminal);
    this.ptyTerminals.set(pending.terminalRuntimeId, pending.ptyTerminal);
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
    this.pendingPtyTerminals.delete(pending.ptyTerminal);
    this.ptyTerminals.set(pending.terminalRuntimeId, pending.ptyTerminal);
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
  async stopTerminalRuntimesForWorktree(worktreePath: string): Promise<void> {
    const worktreePathKey = path.resolve(worktreePath);
    const primaryWorktreePathsBySessionKey =
      indexPrimaryWorktreePathsBySessionKey(loadTaskWorktrees());
    const ptyTerminals: PtyTerminal[] = [];
    for (const [terminalRuntimeId, info] of this.terminalRuntimeMap) {
      if (
        resolveTerminalRuntimeTaskWorktreePath(info, primaryWorktreePathsBySessionKey) !==
        worktreePathKey
      ) {
        continue;
      }
      const ptyTerminal = this.ptyTerminals.get(terminalRuntimeId);
      if (ptyTerminal) {
        ptyTerminals.push(ptyTerminal);
      }
    }
    await Promise.all(ptyTerminals.map((ptyTerminal) => killPtyAndWait(ptyTerminal)));
  }

  private findStandaloneTerminalRuntimeId(worktreePath: string): string | null {
    const worktreePathKey = path.resolve(worktreePath);
    for (const [terminalRuntimeId, info] of this.terminalRuntimeMap) {
      if (info.provider || path.resolve(info.launchWorktreePath) !== worktreePathKey) {
        continue;
      }
      if (this.ptyTerminals.has(terminalRuntimeId)) {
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
      this.events.rateLimitStopsChanged();
    }
  }

  private clearTerminalRuntimeStates(): void {
    this.terminalRuntimeLastOutputAt.clear();
    this.terminalRuntimeLastInputAt.clear();
    this.sessionMonitorStates.clear();
    this.rateLimitStops.clear();
    this.events.rateLimitStopsChanged();
    this.scheduleRateLimitReset();
    this.stopSessionMonitor();
  }

  private async resolveLazySessionId(
    agent: Agent,
    pending: PendingProviderTerminal,
    terminalRuntimeId: string,
  ): Promise<void> {
    let agentSessionId: string;
    try {
      agentSessionId = await agent.waitForSessionId(toPendingSession(pending));
    } catch (error) {
      // Exiting cancels initialization. A live process that fails to initialize
      // must report the failure and release its runtime, just like eager startup.
      if (!pending.ptyTerminal.hasExited()) {
        pending.startupFailureReported = true;
        this.services.errors.recordAppError(
          this.services.errors.toAppError(error, { command: agent.command }),
        );
        pending.ptyTerminal.kill();
      }
      return;
    }
    if (pending.ptyTerminal.hasExited()) {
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
    const ptyTerminals = [...this.ptyTerminals.values(), ...this.pendingPtyTerminals.values()];
    this.ptyTerminals.clear();
    this.ptyAttachments.clear();
    this.pendingPtyTerminals.clear();
    this.clearTerminalRuntimeStates();
    await Promise.all(ptyTerminals.map((ptyTerminal) => killPtyAndWait(ptyTerminal)));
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
    const ptyTerminal = this.ptyTerminals.get(terminalRuntimeId);
    const detectedActivityState =
      this.services.agents
        .get(runtime.provider)
        .detectActivityState?.(
          ptyTerminal?.getTitle() ?? "",
          () => ptyTerminal?.getVisibleText() ?? "",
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
  // 以降の更新はこの push で届く。rate limit で止まっている session も取り直す。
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
      return;
    }
    void this.refreshRateLimitStops();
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
      const preview =
        (await loadStoredSessionPreview(this.services.agents, provider, agentSessionId)) ?? "";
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
    const worktree = await this.services.worktrees.find(worktreeId);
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
    const suggestedSessions = await loadSuggestedWorktreeSessions(this.services.agents, [
      worktreePath,
    ]);
    return (
      (suggestedSessions.get(worktreePath) ?? []).find(
        (session) => toSessionKey(session.provider, session.agentSessionId) === agentSessionKey,
      ) ?? null
    );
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
    void this.emitWorktreeDetail(toWorktreeId(worktree.repoId, worktree.worktreePath));
    if (previousWorktreePath && previousWorktreePath !== toWorktreePathKey(worktree.worktreePath)) {
      this.emitWorktreeDetailForPath(previousWorktreePath);
    }
  }

  private async activateWorktreeSession(
    target: WorktreeSessionResumeTarget,
    options: { detachMissingPrimary: boolean },
  ): Promise<Result<string, AppError>> {
    const agentSessionKey = toSessionKey(target.provider, target.agentSessionId);
    if (this.activatingSessionKeys.has(agentSessionKey)) {
      return fail({
        code: "command_failed",
        message: "This session is already starting.",
      });
    }

    this.activatingSessionKeys.add(agentSessionKey);
    const agent = this.services.agents.get(target.provider);
    let pending: PendingProviderTerminal | null = null;
    try {
      if (!(await agent.hasStoredSession(target.agentSessionId))) {
        if (options.detachMissingPrimary) {
          detachPrimarySessionByPath(target.project, {
            provider: target.provider,
            agentSessionId: target.agentSessionId,
          });
          void this.emitWorktreeDetail(target.worktreeId);
        }
        const appError: AppError = {
          code: "command_failed",
          message: "This session no longer exists.",
          detail: `${target.provider} session ${target.agentSessionId} was not found in saved conversations.`,
        };
        this.services.errors.recordAppError(appError);
        return fail(appError);
      }

      pending = this.launchPendingProviderTerminal(
        agent,
        await agent.createResumeLaunch(target),
        "Failed to resume session",
        target.repoPath,
      );
      this.registerTerminalRuntime(pending, target.agentSessionId);
      return ok(pending.terminalRuntimeId);
    } catch (error) {
      if (pending && !pending.ptyTerminal.hasExited()) {
        pending.ptyTerminal.kill();
      }
      const appError = this.services.errors.toAppError(error, { command: agent.command });
      if (!pending?.startupFailureReported) {
        this.services.errors.recordAppError(appError);
      }
      return fail(appError);
    } finally {
      this.activatingSessionKeys.delete(agentSessionKey);
    }
  }

  private async resumePrimaryWorktreeSession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection, AppError>> {
    const target = await this.findPrimarySessionResumeTarget(worktreeId, agentSessionKey);
    if (!target) {
      const appError: AppError = {
        code: "unknown",
        message: "This primary session no longer exists.",
      };
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }

    const activeTerminalRuntimeId = this.getTerminalRuntimeIdsBySessionKey().get(agentSessionKey);
    if (activeTerminalRuntimeId && this.ptyTerminals.has(activeTerminalRuntimeId)) {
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
  ): Promise<Result<WorktreeSessionSelection, AppError>> {
    const worktree = await this.services.worktrees.find(worktreeId);
    if (!worktree) {
      const appError: AppError = {
        code: "unknown",
        message: "This worktree no longer exists.",
      };
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }

    const suggestedSession = await this.findSuggestedSession(
      worktree.worktreePath,
      agentSessionKey,
    );
    if (!suggestedSession) {
      const appError: AppError = {
        code: "unknown",
        message: "This suggested session no longer exists.",
      };
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }

    this.promotePrimarySession(worktree, suggestedSession);
    return this.resumePrimaryWorktreeSession(worktreeId, agentSessionKey);
  }

  private async deliverInitialPrompt(
    agent: Agent,
    pending: PendingProviderTerminal,
  ): Promise<void> {
    const initialPrompt = pending.initialPrompt;
    if (pending.ptyTerminal.hasExited() || initialPrompt === null) {
      return;
    }
    const agentSessionId = pending.agentSessionId;
    const hasRecordedInitialInput = agent.hasRecordedInitialInput;
    const verify =
      hasRecordedInitialInput && agentSessionId
        ? () => hasRecordedInitialInput(agentSessionId, initialPrompt)
        : undefined;
    this.markTerminalRuntimeInput(pending.terminalRuntimeId);
    try {
      const verified = await pending.ptyTerminal.submitInput(initialPrompt, { verify });
      if (verified) {
        return;
      }
      console.warn("[Yuru] initial input was not recorded by the provider", {
        terminalRuntimeId: pending.terminalRuntimeId,
        provider: pending.provider,
        agentSessionId,
      });
      this.services.errors.recordAppWarning({
        code: "unknown",
        message: `The initial prompt may not have been delivered to the ${SESSION_PROVIDER_LABELS[agent.id]} session.`,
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

  private async startSession(agent: Agent, pending: PendingProviderTerminal): Promise<string> {
    const terminalRuntimeId = pending.terminalRuntimeId;

    if (agent.resolvesSessionIdLazily) {
      this.registerTerminalRuntime(pending, null);
      void this.resolveLazySessionId(agent, pending, terminalRuntimeId);
      return terminalRuntimeId;
    }

    const agentSessionId = await agent.waitForSessionId(toPendingSession(pending));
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
