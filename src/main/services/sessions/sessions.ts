import { randomUUID } from "crypto";
import path from "path";
import type { AgentId } from "../../../shared/agents.js";
import type { Result } from "../../../shared/result.js";
import type {
  SessionStartError,
  StartedTerminalRuntime,
  TopicSessions,
} from "../../../shared/sessions.js";
import type { TerminalRuntimeId } from "../../../shared/terminal-runtimes.js";
import { watchWorktreeAdds, type WorktreeAddWatcher } from "../../infra/git/trace2.js";
import { fail, ok } from "../../result.js";
import type { Agent, Agents, Launch, SessionLaunch, StartedAgent } from "../agents/index.js";
import type { Errors } from "../errors/index.js";
import type { Repos } from "../repos/index.js";
import type {
  TerminalRuntimeInfo,
  TerminalRuntimeOwner,
  TerminalRuntimes,
} from "../terminal-runtimes/index.js";
import type { StoredTopic, Topics } from "../topics/index.js";
import type { Worktrees } from "../worktrees/index.js";
import { createTerminalEnv } from "./terminal-env.js";
import { deriveTopicNameFromPrompt } from "./topic-name.js";

interface SessionsEvents {
  // topic の session の表示状態が変わった。読み直した値を送り終えてから解決する。
  topicSessionsChanged(topicId: string): Promise<void>;
  // repo の main で動いている素のターミナルの顔ぶれが変わった。
  mainTerminalsChanged(repoId: string): Promise<void>;
}

interface SessionsServices {
  repos: Repos;
  worktrees: Worktrees;
  topics: Topics;
  agents: Agents;
  terminalRuntimes: TerminalRuntimes;
  errors: Errors;
}

// yuru CLI から始める session。topicId が無ければ、新しい topic を作って始める。
interface ApiSessionRequest {
  topicId: string | null;
  topicName?: string;
  repoPath: string | null;
  worktreePath: string | null;
  provider: AgentId;
  initialPrompt?: string;
  model?: string;
}

// topic の agent の session と、repo の main で開く素のターミナル。端末そのものは
// TerminalRuntimes、session の記録は Topics が持つ。
export class Sessions {
  // resume を始めてから端末が動き出すまでの session。同じ session を二重に起動しない。
  private readonly activatingSessionIds = new Set<string>();
  // topic の session の端末ごとの、git が直接作る worktree の見張り。端末が終わったら止める。
  private readonly worktreeAddWatchers = new Map<string, WorktreeAddWatcher>();
  private readonly events: SessionsEvents;
  private readonly terminalEnv: { apiSocketPath: string; yuruCliPath: string };
  private readonly services: SessionsServices;

  constructor(
    events: SessionsEvents,
    terminalEnv: { apiSocketPath: string; yuruCliPath: string },
    services: SessionsServices,
  ) {
    this.events = events;
    this.terminalEnv = terminalEnv;
    this.services = services;
    services.terminalRuntimes.addTerminalRuntimeListener({
      onActivityOrPreviewChanged: (info) => {
        this.emitOwnerChanged(info.owner);
      },
      onExited: (terminalRuntimeId, info) => {
        this.stopWatchingWorktreeAdds(terminalRuntimeId);
        this.handleRuntimeExited(info);
      },
    });
    services.topics.addTopicCloseListener({
      stopProcesses: (topicId) => this.stopTopicRuntimes(topicId),
    });
  }

  // topic の session の表示状態。並びは topic の session の並び。
  async getTopicSessions(topicId: string): Promise<TopicSessions> {
    const sessions = this.services.topics.findTopic(topicId)?.sessions ?? [];
    const previews = await Promise.all(
      sessions.map((session) =>
        session.agentSessionId === null
          ? null
          : this.services.agents
              .getAgent(session.provider)
              .loadStoredSessionPreview(session.agentSessionId),
      ),
    );
    return {
      topicId,
      sessions: sessions.map((session, index) => {
        const runtime = this.services.terminalRuntimes.findSessionRuntime(
          topicId,
          session.sessionId,
        );
        return {
          sessionId: session.sessionId,
          provider: session.provider,
          state: runtime ? "active" : "inactive",
          activityState: runtime?.activityState ?? "waiting",
          preview: previews[index]?.lastMessage ?? "",
          terminalRuntimeId: runtime?.terminalRuntimeId ?? null,
        };
      }),
    };
  }

  // repo の main で動いている素のターミナル。開いた順。
  listMainTerminals(repoId: string): TerminalRuntimeId[] {
    return [...this.services.terminalRuntimes.getInfos()]
      .filter(([, info]) => info.owner.kind === "main" && info.owner.repoId === repoId)
      .map(([terminalRuntimeId]) => terminalRuntimeId);
  }

  async createTopicSession(topicId: string, provider: AgentId): Promise<StartedTerminalRuntime> {
    try {
      const topic = this.services.topics.findTopic(topicId);
      if (!topic) {
        throw new Error("This topic no longer exists.");
      }
      const terminalRuntimeId = await this.startNewSession(topic, provider, {
        focusWorktreePath: null,
      });
      return { terminalRuntimeId };
    } finally {
      await this.events.topicSessionsChanged(topicId);
    }
  }

  // yuru CLI から始める session。topic の session の端末からなら、その topic に加える。
  async createSessionFromApi(
    request: ApiSessionRequest,
  ): Promise<Result<{ topicId: string; provider: AgentId }, { message: string }>> {
    const agent = this.services.agents.getAgent(request.provider);
    try {
      const topic = await this.resolveApiTopic(request);
      if (!topic.ok) {
        this.services.errors.recordAppError({ code: "unknown", message: topic.error.message });
        return topic;
      }
      const focusWorktreePath =
        request.worktreePath === null ? null : path.resolve(request.worktreePath);
      if (focusWorktreePath !== null) {
        this.services.topics.linkWorktree(topic.data.id, focusWorktreePath, false);
      }
      await this.startNewSession(topic.data, request.provider, {
        focusWorktreePath,
        initialPrompt: request.initialPrompt,
        model: request.model,
      });
      await this.events.topicSessionsChanged(topic.data.id);
      return ok({ topicId: topic.data.id, provider: request.provider });
    } catch (error) {
      const appError = this.services.errors.formatAppError(error, { command: agent.command });
      this.services.errors.recordAppError(appError);
      return fail(appError);
    }
  }

  async resumeTopicSession(
    topicId: string,
    sessionId: string,
  ): Promise<Result<StartedTerminalRuntime, SessionStartError>> {
    try {
      return await this.resumeSession(topicId, sessionId);
    } finally {
      await this.events.topicSessionsChanged(topicId);
    }
  }

  // session を topic から外す。agent の session 履歴には触れない。動いている間は外させない
  // (画面は inactive のときだけ detach を出すが、一覧が古い場合はここで拒否して Errors に出す)。
  async detachTopicSession(topicId: string, sessionId: string): Promise<void> {
    if (this.services.terminalRuntimes.findSessionRuntime(topicId, sessionId)) {
      throw new Error("This session is still running. Exit it in the terminal before detaching.");
    }
    this.services.topics.updateTopicSessions(topicId, (sessions) =>
      sessions.filter((session) => session.sessionId !== sessionId),
    );
    await this.events.topicSessionsChanged(topicId);
  }

  // 並び替えは renderer が持っている、その topic の全 session を順に送る。書けなかった時は
  // 一覧が古かった時なので、Errors には残さない。renderer は今の並びに戻す。
  async reorderTopicSessions(topicId: string, sessionIds: string[]): Promise<void> {
    this.services.topics.updateTopicSessions(topicId, (sessions) => {
      const byId = new Map(sessions.map((session) => [session.sessionId, session]));
      const reordered = sessionIds.flatMap((sessionId) => byId.get(sessionId) ?? []);
      return reordered.length === sessions.length && new Set(sessionIds).size === sessionIds.length
        ? reordered
        : null;
    });
    await this.events.topicSessionsChanged(topicId);
  }

  async openMainTerminal(repoId: string): Promise<StartedTerminalRuntime> {
    const repo = this.services.repos.findById(repoId);
    if (!repo) {
      throw new Error("This repository is no longer registered in Yuru.");
    }
    const { terminalRuntimeId } = this.services.terminalRuntimes.startTerminal({
      cwd: repo.repoPath,
      env: this.createEnv(repo.repoPath, null, null),
      info: {
        owner: { kind: "main", repoId },
        provider: null,
        agentSessionId: null,
        startedAt: Date.now(),
      },
    });
    await this.events.mainTerminalsChanged(repoId);
    return { terminalRuntimeId };
  }

  private async resolveApiTopic(
    request: ApiSessionRequest,
  ): Promise<Result<StoredTopic, { message: string }>> {
    if (request.topicId !== null) {
      const topic = this.services.topics.findTopic(request.topicId);
      return topic ? ok(topic) : fail({ message: "The topic of this session no longer exists." });
    }
    const targetPath = request.worktreePath ?? request.repoPath;
    const worktreeId = targetPath ? await this.services.worktrees.findWorktreeId(targetPath) : null;
    const repo = worktreeId ? this.services.worktrees.findWorktreeRepo(worktreeId) : null;
    if (!repo) {
      return fail({
        message: `"${targetPath ?? ""}" does not belong to a repository registered in Yuru.`,
      });
    }
    const name =
      request.topicName?.trim() ||
      deriveTopicNameFromPrompt(request.initialPrompt) ||
      (request.worktreePath ? path.basename(request.worktreePath) : "New topic");
    const created = await this.services.topics.createTopic(repo.id, name);
    const topic = created.ok ? this.services.topics.findTopic(created.data.topicId) : null;
    return topic ? ok(topic) : fail({ message: "Could not create a topic for this session." });
  }

  private async startNewSession(
    topic: StoredTopic,
    provider: AgentId,
    options: { focusWorktreePath: string | null; initialPrompt?: string; model?: string },
  ): Promise<string> {
    const repo = this.services.repos.findById(topic.repoId);
    if (!repo) {
      throw new Error("This repository is no longer registered in Yuru.");
    }
    const agent = this.services.agents.getAgent(provider);
    const sessionId = randomUUID();
    const launch = await agent.createSessionLaunch({
      sessionId,
      repoPath: repo.repoPath,
      topicName: topic.name,
      worktrees: await this.services.topics.listTopicWorktrees(topic.id),
      ...options,
    });
    this.services.topics.updateTopicSessions(topic.id, (sessions) => [
      ...sessions,
      { sessionId, provider, agentSessionId: null, cwd: launch.cwd },
    ]);
    // 端末は session ID が分かる前に登録して見せる。起動中の trust や login の画面に
    // 答えられるようにするため。ID は裏で待ち、分かったら記録と runtime に付ける。
    const info: TerminalRuntimeInfo = {
      owner: { kind: "session", topicId: topic.id, sessionId },
      provider,
      agentSessionId: null,
      startedAt: Date.now(),
    };
    let started;
    try {
      started = await this.startProviderTerminal(
        agent,
        launch,
        "Failed to start session",
        repo,
        info,
      );
    } catch (error) {
      this.forgetSession(topic.id, sessionId);
      throw error;
    }
    void this.resolveSessionId(agent, info, started.terminalRuntimeId, launch, {
      terminal: started.terminal,
      pid: started.pid,
      startedAt: info.startedAt,
    });
    return started.terminalRuntimeId;
  }

  private async resumeSession(
    topicId: string,
    sessionId: string,
  ): Promise<Result<StartedTerminalRuntime, SessionStartError>> {
    const topic = this.services.topics.findTopic(topicId);
    const session = topic?.sessions.find((entry) => entry.sessionId === sessionId);
    const repo = topic ? this.services.repos.findById(topic.repoId) : null;
    if (!topic || !session || !repo) {
      throw new Error("This session no longer exists.");
    }
    const running = this.services.terminalRuntimes.findSessionRuntime(topicId, sessionId);
    if (running) {
      return ok({ terminalRuntimeId: running.terminalRuntimeId });
    }
    if (session.agentSessionId === null) {
      throw new Error("This session has not started yet.");
    }
    if (this.activatingSessionIds.has(sessionId)) {
      return fail({ kind: "already-starting" });
    }
    this.activatingSessionIds.add(sessionId);
    const agent = this.services.agents.getAgent(session.provider);
    try {
      if (!(await agent.hasStoredSession(session.agentSessionId))) {
        this.forgetSession(topicId, sessionId);
        throw new Error("This session no longer exists.", {
          cause: `${session.provider} session ${session.agentSessionId} was not found in saved conversations.`,
        });
      }
      const launch = await agent.createResumeLaunch({
        provider: session.provider,
        agentSessionId: session.agentSessionId,
        cwd: session.cwd,
      });
      const { terminalRuntimeId } = await this.startProviderTerminal(
        agent,
        launch,
        "Failed to resume session",
        repo,
        {
          owner: { kind: "session", topicId, sessionId },
          provider: session.provider,
          agentSessionId: session.agentSessionId,
          startedAt: Date.now(),
        },
      );
      return ok({ terminalRuntimeId });
    } finally {
      this.activatingSessionIds.delete(sessionId);
    }
  }

  private createEnv(
    repoPath: string,
    topicId: string | null,
    gitTraceEndpoint: string | null,
  ): Record<string, string> {
    return createTerminalEnv(process.env, this.services.agents.listAgents(), {
      ...this.terminalEnv,
      repoPath,
      topicId,
      gitTraceEndpoint,
    });
  }

  // agent の端末を repo のルートで起動し、runtime として登録する。
  private async startProviderTerminal(
    agent: Agent,
    launch: Launch,
    launchLabel: string,
    repo: { repoPath: string },
    info: TerminalRuntimeInfo,
  ) {
    const topicId = info.owner.kind === "session" ? info.owner.topicId : null;
    const watcher = topicId === null ? null : await this.watchWorktreeAdds(topicId);
    let started;
    try {
      started = this.services.terminalRuntimes.startTerminal({
        cwd: launch.cwd,
        env: this.createEnv(repo.repoPath, topicId, watcher?.endpoint ?? null),
        startupCommand: { command: agent.command, args: launch.args, launchLabel },
        info,
      });
    } catch (error) {
      watcher?.stop();
      throw error;
    }
    if (watcher !== null) {
      this.worktreeAddWatchers.set(started.terminalRuntimeId, watcher);
    }
    return started;
  }

  // topic の session の端末で git が直接作る worktree を見張る。作り始めたら、その topic の session
  // が作った worktree として紐づけ、作りかけのまま消えたら外す。見張りを用意できなくても session は
  // 始める (git で直接作った worktree が紐づかないだけ)。
  private async watchWorktreeAdds(topicId: string): Promise<WorktreeAddWatcher | null> {
    const recordWarning = (error: unknown): void => {
      this.services.errors.recordAppWarning(this.services.errors.formatAppError(error));
    };
    const linkedWorktreePathByReportedPath = new Map<string, Promise<string | null>>();
    try {
      return await watchWorktreeAdds({
        onCheckoutStarted: (reportedPath) => {
          const linked = this.services.topics
            .linkCreatedWorktree(topicId, reportedPath)
            .catch((error: unknown) => {
              recordWarning(error);
              return null;
            });
          linkedWorktreePathByReportedPath.set(reportedPath, linked);
        },
        onAddFinished: (reportedPath) => {
          const linked = linkedWorktreePathByReportedPath.get(reportedPath);
          linkedWorktreePathByReportedPath.delete(reportedPath);
          void linked
            ?.then((worktreePath) =>
              worktreePath === null
                ? undefined
                : this.services.topics.unlinkMissingWorktree(worktreePath),
            )
            .catch(recordWarning);
        },
        onError: recordWarning,
      });
    } catch (error) {
      recordWarning(error);
      return null;
    }
  }

  private stopWatchingWorktreeAdds(terminalRuntimeId: string): void {
    this.worktreeAddWatchers.get(terminalRuntimeId)?.stop();
    this.worktreeAddWatchers.delete(terminalRuntimeId);
  }

  // 終了するときに、すべての見張りを止める (止めた runtime の終了は知らされない)。
  stopAllWorktreeAddWatchers(): void {
    for (const watcher of this.worktreeAddWatchers.values()) {
      watcher.stop();
    }
    this.worktreeAddWatchers.clear();
  }

  private async resolveSessionId(
    agent: Agent,
    info: TerminalRuntimeInfo,
    terminalRuntimeId: string,
    launch: SessionLaunch,
    started: StartedAgent,
  ): Promise<void> {
    let agentSessionId: string;
    try {
      agentSessionId = await launch.waitForSessionId(started);
    } catch (error) {
      // 終わったプロセスは、TerminalRuntimes が終了コードを見て知らせる。生きているのに
      // 初期化に失敗したプロセスは、失敗を知らせて runtime を手放す。
      if (this.services.terminalRuntimes.getInfos().has(terminalRuntimeId)) {
        this.services.errors.recordAppError(
          this.services.errors.formatAppError(error, { command: agent.command }),
        );
        void this.services.terminalRuntimes.killTerminalRuntime(terminalRuntimeId);
      }
      return;
    }
    if (
      info.owner.kind !== "session" ||
      !this.services.terminalRuntimes.getInfos().has(terminalRuntimeId)
    ) {
      return;
    }
    const { topicId, sessionId } = info.owner;
    this.services.topics.updateTopicSessions(topicId, (sessions) =>
      sessions.map((session) =>
        session.sessionId === sessionId ? { ...session, agentSessionId } : session,
      ),
    );
    this.services.terminalRuntimes.setAgentSessionId(terminalRuntimeId, agentSessionId);
    this.emitOwnerChanged(info.owner);
  }

  // runtime が終わった。agent が session を作る前に終わった session は resume できないので消す。
  private handleRuntimeExited(info: TerminalRuntimeInfo): void {
    if (info.owner.kind === "session" && info.agentSessionId === null) {
      const { topicId, sessionId } = info.owner;
      const unresolved = this.services.topics
        .findTopic(topicId)
        ?.sessions.some(
          (session) => session.sessionId === sessionId && session.agentSessionId === null,
        );
      if (unresolved) {
        this.forgetSession(topicId, sessionId);
      }
    }
    this.emitOwnerChanged(info.owner);
  }

  private forgetSession(topicId: string, sessionId: string): void {
    this.services.topics.updateTopicSessions(topicId, (sessions) =>
      sessions.filter((session) => session.sessionId !== sessionId),
    );
  }

  private async stopTopicRuntimes(topicId: string): Promise<void> {
    await Promise.all(
      [...this.services.terminalRuntimes.getInfos()]
        .filter(([, info]) => info.owner.kind === "session" && info.owner.topicId === topicId)
        .map(([terminalRuntimeId]) =>
          this.services.terminalRuntimes.killTerminalRuntime(terminalRuntimeId),
        ),
    );
  }

  private emitOwnerChanged(owner: TerminalRuntimeOwner): void {
    if (owner.kind === "session") {
      void this.events.topicSessionsChanged(owner.topicId);
    } else {
      void this.events.mainTerminalsChanged(owner.repoId);
    }
  }
}
