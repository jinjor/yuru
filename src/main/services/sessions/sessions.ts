import path from "path";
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
import { toWorktreeId, toWorktreePath, toWorktreePathKey } from "../../worktree-identity.js";
import type { Worktrees } from "../worktrees/index.js";
import {
  type Agents,
  type Launch,
  type StartedAgent,
  type Agent,
  type WorktreeContext,
  type WorktreeLaunch,
} from "../agents/index.js";
import type { StartedTerminal, TerminalRuntimeInfo } from "./terminal/runtime.js";
import { TerminalRuntimes } from "./terminal/terminal-runtimes.js";
import type {
  SessionStartError,
  SuggestedSessionListItem,
  WorktreeSessionSelection,
  SuggestedWorktreeSession,
  WorktreeSessions,
} from "../../../shared/sessions.js";
import type { AgentId } from "../../../shared/agents.js";
import type { Result } from "../../../shared/result.js";
import { toSessionKey } from "../../session-identity.js";
import { createTerminalEnv, type TerminalEnvOptions } from "./terminal/env.js";
import type { Repos } from "../repos/index.js";
import {
  indexPrimaryWorktreePathsBySessionKey,
  indexTerminalRuntimeIdsByTaskWorktreePath,
  isUnresolvedProviderRuntime,
  resolveTerminalRuntimeTaskWorktreePath,
} from "./terminal/runtime-routing.js";
import { fail, ok } from "../../result.js";
import type { Errors } from "../errors/index.js";

interface WorktreeSessionResumeTarget {
  provider: AgentId;
  agentSessionId: string;
  cwd: string;
  project: string;
  repoPath: string;
  worktreeId: string;
}

function emptyWorktreeSessions(worktreeId: string): WorktreeSessions {
  return {
    worktreeId,
    primarySessions: [],
    activeTerminalRuntimeIds: [],
  };
}

interface SessionsEvents {
  ptyData(terminalRuntimeId: string, data: string): void;
  terminalRuntimeExited(terminalRuntimeId: string): void;
  // worktree 1 件ぶんの session の表示状態が変わった。読み直した値を送り終えてから解決する。
  worktreeSessionsChanged(worktreeId: string): Promise<void>;
}

type SessionsTerminalEnv = Pick<TerminalEnvOptions, "apiSocketPath" | "yuruCliPath">;

// worktree に結びつく agent の session。session を動かす端末は TerminalRuntimes に任せる。
export class Sessions {
  private readonly terminalRuntimes: TerminalRuntimes;
  private readonly activatingSessionKeys = new Set<string>();
  // 提案する session の走査結果。agent store 全体の走査になるので、購読中は worktree ごとに
  // 1 回だけ走査して素の候補をキャッシュする。
  private readonly suggestedSessionScans = new Map<string, Promise<SuggestedWorktreeSession[]>>();
  private readonly terminalRuntimeExitListeners: Array<(terminalRuntimeId: string) => void> = [];

  private readonly events: SessionsEvents;
  private readonly terminalEnv: SessionsTerminalEnv;
  private readonly services: {
    repos: Repos;
    worktrees: Worktrees;
    agents: Agents;
    errors: Errors;
  };

  constructor(
    events: SessionsEvents,
    terminalEnv: SessionsTerminalEnv,
    services: {
      repos: Repos;
      worktrees: Worktrees;
      agents: Agents;
      errors: Errors;
    },
  ) {
    this.events = events;
    this.terminalEnv = terminalEnv;
    this.services = services;
    this.terminalRuntimes = new TerminalRuntimes(
      {
        onPtyData: (terminalRuntimeId, data) => {
          this.events.ptyData(terminalRuntimeId, data);
        },
        onTerminalRuntimeExited: (terminalRuntimeId, info) => {
          this.handleTerminalRuntimeExited(terminalRuntimeId, info);
        },
        onActivityOrPreviewChanged: (info) => {
          this.emitWorktreeSessionsForRuntime(info);
        },
        onAgentExitedAbnormally: (error) => {
          this.services.errors.recordAppError(this.services.errors.toAppError(error));
        },
      },
      { agents: services.agents },
    );
    services.worktrees.addRemovalListener({
      stopProcesses: (worktreePath) => this.stopTerminalRuntimesForWorktree(worktreePath),
      onRemoved: (_worktreeId, worktreePath) => {
        this.removeWorktree(worktreePath);
      },
    });
  }

  addTerminalRuntimeExitListener(listener: (terminalRuntimeId: string) => void): void {
    this.terminalRuntimeExitListeners.push(listener);
  }

  // worktree 1 件ぶんの session の表示状態。Git には行かず、metadata と動いている runtime、
  // それに primary session の preview だけを読む。
  async getWorktreeSessions(worktreeId: string): Promise<WorktreeSessions> {
    const worktreePath = toWorktreePath(worktreeId);
    if (!worktreePath) {
      return emptyWorktreeSessions(worktreeId);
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
        this.terminalRuntimes.getInfos(),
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

  // Yuru の外で作られ、この worktree に紐づいていると推測される session。agent store 全体の
  // 走査は worktree ごとに 1 回だけキャッシュし、primary の除外や実行状態・preview は
  // 呼び出し時点の最新から組み立て直す。
  async getSuggestedSessions(worktreeId: string): Promise<SuggestedSessionListItem[]> {
    const worktreePath = toWorktreePath(worktreeId);
    if (!worktreePath) {
      return [];
    }
    const worktreePathKey = toWorktreePathKey(worktreePath);
    const suggestedSessions = await this.scanSuggestedSessions(worktreeId, worktreePath);
    const primarySessions =
      loadTaskWorktrees().find(
        (taskWorktree) => toWorktreePathKey(taskWorktree.worktreePath) === worktreePathKey,
      )?.primarySessions ?? [];
    const source = await this.loadSessionDisplaySource(suggestedSessions);
    return toSuggestedSessionListItems(
      suggestedSessions,
      new Set(
        primarySessions.map((session) => toSessionKey(session.provider, session.agentSessionId)),
      ),
      source,
    );
  }

  forgetSuggestedSessions(worktreeId: string): void {
    this.suggestedSessionScans.delete(worktreeId);
  }

  private scanSuggestedSessions(
    worktreeId: string,
    worktreePath: string,
  ): Promise<SuggestedWorktreeSession[]> {
    let scan = this.suggestedSessionScans.get(worktreeId);
    if (!scan) {
      // 走査の失敗は Errors に入れ、提案は無いものとして扱う。
      scan = this.services.agents
        .findSessionsRelatedToWorktrees([worktreePath])
        .then((byWorktreePath) => byWorktreePath.get(worktreePath) ?? [])
        .catch((error: unknown) => {
          this.services.errors.recordAppError(this.services.errors.toAppError(error));
          return [];
        });
      this.suggestedSessionScans.set(worktreeId, scan);
    }
    return scan;
  }

  // 更新のための再起動が止めてしまう作業があるか。動いている runtime の活動状態で決まる。
  hasWorkingSession(): boolean {
    return [...this.terminalRuntimes.getActivityStates().values()].includes("working");
  }

  private async loadSessionDisplaySource(
    sessions: readonly { provider: AgentId; agentSessionId: string }[],
  ): Promise<SessionDisplaySource> {
    const previews = await Promise.all(
      sessions.map(async (session) => {
        const preview = await this.services.agents
          .getAgent(session.provider)
          .loadStoredSessionPreview(session.agentSessionId);
        return [
          toSessionKey(session.provider, session.agentSessionId),
          preview?.lastMessage ?? "",
        ] as const;
      }),
    );
    return {
      terminalRuntimeIdsBySessionKey: this.getTerminalRuntimeIdsBySessionKey(),
      agentActivityStatesByTerminalRuntimeId: this.terminalRuntimes.getActivityStates(),
      previewsBySessionKey: new Map(previews),
    };
  }

  // runtime の状態が変わった時の push 先。primary link を持つ runtime はその primary の
  // worktree、持たない runtime は起動対象の worktree に出ている。
  private emitWorktreeSessionsForRuntime(runtime: TerminalRuntimeInfo): void {
    const worktreePath = resolveTerminalRuntimeTaskWorktreePath(
      runtime,
      indexPrimaryWorktreePathsBySessionKey(loadTaskWorktrees()),
    );
    if (worktreePath) {
      this.emitWorktreeSessionsForPath(worktreePath);
    }
  }

  private emitWorktreeSessionsForPath(worktreePath: string): void {
    void this.findWorktreeIdForPath(worktreePath)
      .then((worktreeId) => {
        if (worktreeId) {
          void this.events.worktreeSessionsChanged(worktreeId);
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
    const repos = this.services.repos.listRepos();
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

  attachPty(terminalRuntimeId: string): Promise<string> {
    return this.terminalRuntimes.attach(terminalRuntimeId);
  }

  readyPty(terminalRuntimeId: string): void {
    this.terminalRuntimes.ready(terminalRuntimeId);
  }

  detachPty(terminalRuntimeId: string): void {
    this.terminalRuntimes.detach(terminalRuntimeId);
  }

  async resumePrimarySession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection, SessionStartError>> {
    try {
      return await this.resumePrimaryWorktreeSession(worktreeId, agentSessionKey);
    } finally {
      await this.events.worktreeSessionsChanged(worktreeId);
    }
  }

  // 並び替えは renderer が持っているホームの全 primary session を順に送る。書けなかった時は
  // 一覧が古かった時なので、error center には残さない。renderer は今の並びに戻す。
  async reorderPrimarySessions(worktreeId: string, agentSessionKeys: string[]): Promise<void> {
    const worktree = await this.services.worktrees.findWorktree(worktreeId);
    if (!worktree || !savePrimarySessionOrder(worktree.worktreePath, agentSessionKeys)) {
      return;
    }
    await this.events.worktreeSessionsChanged(worktreeId);
  }

  async resumeSuggestedSession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection, SessionStartError>> {
    try {
      return await this.resumeSuggestedWorktreeSession(worktreeId, agentSessionKey);
    } finally {
      await this.events.worktreeSessionsChanged(worktreeId);
    }
  }

  // primary session の strong link だけを外す。worktree・Git の変更・provider store の
  // session 履歴には触れない。active な terminal runtime を持つ間は外させない
  // (UI は inactive の時だけ detach を出すが、一覧が古い場合はここで拒否して error center に出す)。
  async detachPrimarySession(worktreeId: string, agentSessionKey: string): Promise<void> {
    const target = await this.findPrimarySessionResumeTarget(worktreeId, agentSessionKey);
    if (!target) {
      throw new Error("This primary session no longer exists.");
    }

    const activeTerminalRuntimeId = this.getTerminalRuntimeIdsBySessionKey().get(agentSessionKey);
    if (activeTerminalRuntimeId !== undefined) {
      throw new Error("This session is still running. Exit it in the terminal before detaching.");
    }

    detachPrimarySessionByPath(target.project, {
      provider: target.provider,
      agentSessionId: target.agentSessionId,
    });
    await this.events.worktreeSessionsChanged(worktreeId);
  }

  // worktree が消えた。その worktree との primary session の結びつきを消す。同じ path に
  // 後から作った worktree に、前の session が出てこないようにする。
  private removeWorktree(worktreePath: string): void {
    removeTaskWorktreeByPath(worktreePath);
  }

  // 起動時の掃除。登録されている repo の worktree を Git に聞き、もう無い worktree と
  // 登録されていない repo の primary session の記録を消す。
  cleanupStaleTaskWorktrees(): Promise<CleanupStaleTaskWorktreesResult> {
    return cleanupStaleTaskWorktrees(this.services.repos.listRepos());
  }

  async createSessionForWorktree(
    worktreeId: string,
    provider: AgentId,
  ): Promise<WorktreeSessionSelection> {
    try {
      return await this.createWorktreeSession(worktreeId, provider);
    } finally {
      await this.events.worktreeSessionsChanged(worktreeId);
    }
  }

  private async createWorktreeSession(
    worktreeId: string,
    provider: AgentId,
    initialPrompt?: string,
    model?: string,
  ): Promise<WorktreeSessionSelection> {
    const worktree = await this.services.worktrees.findWorktree(worktreeId);
    if (!worktree) {
      throw new Error("This worktree no longer exists.");
    }

    const agent = this.services.agents.getAgent(provider);
    upsertTaskWorktree(worktree.repoId, worktree.worktreePath);
    const launch = await agent.createWorktreeLaunch(
      this.createContextForExistingWorktree(worktree, initialPrompt, model),
    );
    // 端末は session ID が分かる前に登録して見せる。起動中の trust や login の画面に
    // 答えられるようにするため。ID は裏で待ち、分かったら runtime に付ける。
    const info: TerminalRuntimeInfo = {
      provider: agent.id,
      agentSessionId: null,
      launchWorktreePath: launch.worktreePath,
      startedAt: Date.now(),
    };
    const started = this.startProviderTerminal(
      agent,
      launch,
      "Failed to create worktree session",
      worktree.repoPath,
      info,
    );
    void this.resolveSessionId(agent, started.terminalRuntimeId, launch, {
      terminal: started.terminal,
      pid: started.pid,
      startedAt: info.startedAt,
    });
    return { worktreeId, terminalRuntimeId: started.terminalRuntimeId };
  }

  async createSessionForWorktreePath(
    worktreePath: string,
    provider: AgentId,
    initialPrompt?: string,
    model?: string,
  ): Promise<
    Result<
      {
        worktreePath: string;
        provider: AgentId;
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
      const appError = {
        code: "unknown" as const,
        message: `Worktree "${worktreePath}" does not belong to a repository registered in Yuru.`,
      };
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }

    const resolvedWorktreePath = path.resolve(worktreePath);
    const worktreeId = toWorktreeId(repo.id, resolvedWorktreePath);
    try {
      const selection = await this.createWorktreeSession(
        worktreeId,
        provider,
        initialPrompt,
        model,
      );
      return ok({
        worktreePath: resolvedWorktreePath,
        provider,
        agentSessionId:
          this.terminalRuntimes.getInfos().get(selection.terminalRuntimeId)?.agentSessionId ?? null,
      });
    } catch (error) {
      const agent = this.services.agents.getAgent(provider);
      const appError = this.services.errors.toAppError(error, { command: agent.command });
      this.services.errors.recordAppError(appError);
      return fail(appError);
    } finally {
      await this.events.worktreeSessionsChanged(worktreeId);
    }
  }

  async openWorktreeTerminal(worktreeId: string): Promise<WorktreeSessionSelection> {
    try {
      return await this.openStandaloneTerminal(worktreeId);
    } finally {
      await this.events.worktreeSessionsChanged(worktreeId);
    }
  }

  private async openStandaloneTerminal(worktreeId: string): Promise<WorktreeSessionSelection> {
    const worktree = await this.services.worktrees.findWorktree(worktreeId);
    if (!worktree) {
      throw new Error("This worktree no longer exists.");
    }

    const activeTerminalRuntimeId = this.findStandaloneTerminalRuntimeId(worktree.worktreePath);
    if (activeTerminalRuntimeId) {
      return { worktreeId, terminalRuntimeId: activeTerminalRuntimeId };
    }

    const info: TerminalRuntimeInfo = {
      provider: null,
      agentSessionId: null,
      launchWorktreePath: worktree.worktreePath,
      startedAt: Date.now(),
    };
    const { terminalRuntimeId } = this.terminalRuntimes.start({
      cwd: worktree.worktreePath,
      env: createTerminalEnv(process.env, this.services.agents.listAgents(), {
        ...this.terminalEnv,
        repoPath: worktree.repoPath,
        worktreePath: worktree.worktreePath,
      }),
      info,
    });
    this.emitWorktreeSessionsForRuntime(info);
    return { worktreeId, terminalRuntimeId };
  }

  killTerminalRuntime(terminalRuntimeId: string): Promise<void> {
    return this.terminalRuntimes.kill(terminalRuntimeId);
  }

  ptyWrite(terminalRuntimeId: string, data: Uint8Array): void {
    this.terminalRuntimes.write(terminalRuntimeId, data);
  }

  clearAndSubmitInput(terminalRuntimeId: string, text: string): Promise<void> {
    return this.terminalRuntimes.clearAndSubmitInput(terminalRuntimeId, text);
  }

  ptyResize(terminalRuntimeId: string, cols: number, rows: number): void {
    this.terminalRuntimes.resize(terminalRuntimeId, cols, rows);
  }

  async stopAllTerminalRuntimes(): Promise<void> {
    await this.terminalRuntimes.stop();
  }

  getRunningAgentSessions(): Map<string, { provider: AgentId; agentSessionId: string }> {
    const sessions = new Map<string, { provider: AgentId; agentSessionId: string }>();
    for (const [terminalRuntimeId, info] of this.terminalRuntimes.getInfos()) {
      if (info.provider !== null && info.agentSessionId !== null) {
        sessions.set(terminalRuntimeId, {
          provider: info.provider,
          agentSessionId: info.agentSessionId,
        });
      }
    }
    return sessions;
  }

  private getTerminalRuntimeIdsBySessionKey(): Map<string, string> {
    const idsByKey = new Map<string, string>();
    for (const [terminalRuntimeId, info] of this.terminalRuntimes.getInfos()) {
      if (info.provider !== null && info.agentSessionId !== null) {
        idsByKey.set(toSessionKey(info.provider, info.agentSessionId), terminalRuntimeId);
      }
    }
    return idsByKey;
  }

  private getUnresolvedTerminalRuntimesByLaunchWorktreePath(): Map<
    string,
    { provider: AgentId; terminalRuntimeId: string }
  > {
    const terminalRuntimesByWorktreePath = new Map<
      string,
      { provider: AgentId; terminalRuntimeId: string }
    >();
    for (const [terminalRuntimeId, info] of this.terminalRuntimes.getInfos()) {
      if (!isUnresolvedProviderRuntime(info)) {
        continue;
      }
      terminalRuntimesByWorktreePath.set(toWorktreePathKey(info.launchWorktreePath), {
        provider: info.provider,
        terminalRuntimeId,
      });
    }
    return terminalRuntimesByWorktreePath;
  }

  // agent の端末を起動し、runtime として登録する。
  private startProviderTerminal(
    agent: Agent,
    launch: Launch,
    launchLabel: string,
    repoPath: string,
    info: TerminalRuntimeInfo,
  ): StartedTerminal {
    const started = this.terminalRuntimes.start({
      cwd: launch.cwd,
      env: createTerminalEnv(process.env, this.services.agents.listAgents(), {
        ...this.terminalEnv,
        repoPath,
        worktreePath: launch.worktreePath,
      }),
      startupCommand: {
        command: agent.command,
        args: launch.args,
        launchLabel,
      },
      info,
    });
    this.emitWorktreeSessionsForRuntime(info);
    return started;
  }

  // runtime が終わった。その runtime が出ていた worktree を送り直す。
  private handleTerminalRuntimeExited(terminalRuntimeId: string, info: TerminalRuntimeInfo): void {
    for (const listener of this.terminalRuntimeExitListeners) {
      listener(terminalRuntimeId);
    }
    this.events.terminalRuntimeExited(terminalRuntimeId);
    this.emitWorktreeSessionsForRuntime(info);
  }

  // この task worktree に現在結びつく provider runtime / standalone terminal を止める。
  // kill すると pty の onExit が走り runtime の state も片付く。worktree 削除前に呼ぶことで、
  // Yuru 製プロセスを消してから生プロセスチェックにかけられる。
  private async stopTerminalRuntimesForWorktree(worktreePath: string): Promise<void> {
    const worktreePathKey = toWorktreePathKey(worktreePath);
    const primaryWorktreePathsBySessionKey =
      indexPrimaryWorktreePathsBySessionKey(loadTaskWorktrees());
    const terminalRuntimeIds = [...this.terminalRuntimes.getInfos()]
      .filter(
        ([, info]) =>
          resolveTerminalRuntimeTaskWorktreePath(info, primaryWorktreePathsBySessionKey) ===
          worktreePathKey,
      )
      .map(([terminalRuntimeId]) => terminalRuntimeId);
    await Promise.all(
      terminalRuntimeIds.map((terminalRuntimeId) => this.terminalRuntimes.kill(terminalRuntimeId)),
    );
  }

  private findStandaloneTerminalRuntimeId(worktreePath: string): string | null {
    const worktreePathKey = toWorktreePathKey(worktreePath);
    for (const [terminalRuntimeId, info] of this.terminalRuntimes.getInfos()) {
      if (
        info.provider === null &&
        toWorktreePathKey(info.launchWorktreePath) === worktreePathKey
      ) {
        return terminalRuntimeId;
      }
    }
    return null;
  }

  private async resolveSessionId(
    agent: Agent,
    terminalRuntimeId: string,
    launch: WorktreeLaunch,
    started: StartedAgent,
  ): Promise<void> {
    let agentSessionId: string;
    try {
      agentSessionId = await launch.waitForSessionId(started);
    } catch (error) {
      // 終わったプロセスは、TerminalRuntimes が終了コードを見て知らせる。生きているのに
      // 初期化に失敗したプロセスは、失敗を知らせて runtime を手放す。
      if (this.terminalRuntimes.getInfos().has(terminalRuntimeId)) {
        this.services.errors.recordAppError(
          this.services.errors.toAppError(error, { command: agent.command }),
        );
        void this.terminalRuntimes.kill(terminalRuntimeId);
      }
      return;
    }
    if (!this.terminalRuntimes.getInfos().has(terminalRuntimeId)) {
      return;
    }
    // 以降は session が動き出した後の登録処理。ここで失敗しても session 自体は使えるので、
    // 起動失敗として扱わない (kill しない)。
    try {
      // primary を先に attach し、runtime の ID 更新まで await を挟まない。一覧取得からは、
      // launch target 上の ID 未確定 runtime か、primary に結びついた既知 runtime の
      // どちらかとしてだけ観測される。
      attachPrimarySessionByPath(launch.worktreePath, {
        provider: agent.id,
        agentSessionId,
        cwd: launch.cwd,
      });
      this.terminalRuntimes.setAgentSessionId(terminalRuntimeId, agentSessionId);
      this.emitWorktreeSessionsForPath(launch.worktreePath);
    } catch (error) {
      console.warn("[Yuru] failed to register the resolved session", {
        terminalRuntimeId,
        provider: agent.id,
        agentSessionId,
        error,
      });
    }
  }

  private async findPrimarySessionResumeTarget(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<WorktreeSessionResumeTarget | null> {
    const worktree = await this.services.worktrees.findWorktree(worktreeId);
    if (!worktree) {
      return null;
    }
    const taskWorktree = loadTaskWorktrees().find(
      (entry) =>
        entry.repoId === worktree.repoId &&
        toWorktreePathKey(entry.worktreePath) === toWorktreePathKey(worktree.worktreePath),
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
      // cwd を記録する前に書かれた項目は promote に対応する前のもので、どれも repo のルートで
      // 作られていた。なので、ルートを使う。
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
    const suggestedSessions = await this.services.agents.findSessionsRelatedToWorktrees([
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
    void this.events.worktreeSessionsChanged(toWorktreeId(worktree.repoId, worktree.worktreePath));
    if (previousWorktreePath && previousWorktreePath !== toWorktreePathKey(worktree.worktreePath)) {
      this.emitWorktreeSessionsForPath(previousWorktreePath);
    }
  }

  private async activateWorktreeSession(
    target: WorktreeSessionResumeTarget,
    options: { detachMissingPrimary: boolean },
  ): Promise<Result<string, SessionStartError>> {
    const agentSessionKey = toSessionKey(target.provider, target.agentSessionId);
    if (this.activatingSessionKeys.has(agentSessionKey)) {
      return fail({ kind: "already-starting" });
    }

    this.activatingSessionKeys.add(agentSessionKey);
    const agent = this.services.agents.getAgent(target.provider);
    try {
      if (!(await agent.hasStoredSession(target.agentSessionId))) {
        if (options.detachMissingPrimary) {
          detachPrimarySessionByPath(target.project, {
            provider: target.provider,
            agentSessionId: target.agentSessionId,
          });
          void this.events.worktreeSessionsChanged(target.worktreeId);
        }
        throw new Error("This session no longer exists.", {
          cause: `${target.provider} session ${target.agentSessionId} was not found in saved conversations.`,
        });
      }

      const launch = await agent.createResumeLaunch(target);
      const { terminalRuntimeId } = this.startProviderTerminal(
        agent,
        launch,
        "Failed to resume session",
        target.repoPath,
        {
          provider: target.provider,
          agentSessionId: target.agentSessionId,
          launchWorktreePath: launch.worktreePath,
          startedAt: Date.now(),
        },
      );
      return ok(terminalRuntimeId);
    } finally {
      this.activatingSessionKeys.delete(agentSessionKey);
    }
  }

  private async resumePrimaryWorktreeSession(
    worktreeId: string,
    agentSessionKey: string,
  ): Promise<Result<WorktreeSessionSelection, SessionStartError>> {
    const target = await this.findPrimarySessionResumeTarget(worktreeId, agentSessionKey);
    if (!target) {
      throw new Error("This primary session no longer exists.");
    }

    const activeTerminalRuntimeId = this.getTerminalRuntimeIdsBySessionKey().get(agentSessionKey);
    if (activeTerminalRuntimeId !== undefined) {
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
  ): Promise<Result<WorktreeSessionSelection, SessionStartError>> {
    const worktree = await this.services.worktrees.findWorktree(worktreeId);
    if (!worktree) {
      throw new Error("This worktree no longer exists.");
    }

    const suggestedSession = await this.findSuggestedSession(
      worktree.worktreePath,
      agentSessionKey,
    );
    if (!suggestedSession) {
      throw new Error("This suggested session no longer exists.");
    }

    this.promotePrimarySession(worktree, suggestedSession);
    return this.resumePrimaryWorktreeSession(worktreeId, agentSessionKey);
  }
}
