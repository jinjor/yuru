import { randomUUID } from "crypto";
import type { AgentId } from "../../../shared/agents.js";
import type { Result } from "../../../shared/result.js";
import type {
  SessionStartError,
  StartedTerminalRuntime,
  TopicSessions,
  TopicTerminalItem,
} from "../../../shared/sessions.js";
import type { TerminalRuntimeId } from "../../../shared/terminal-runtimes.js";
import { watchWorktreeAdds, type WorktreeAddWatcher } from "../../infra/git/trace2.js";
import { fail, ok } from "../../result.js";
import type { Agent, Agents, SessionLaunch, StartedAgent } from "../agents/index.js";
import type { Errors } from "../errors/index.js";
import type { Repos } from "../repos/index.js";
import type {
  TerminalLaunchRequest,
  TerminalRuntimeInfo,
  TerminalRuntimes,
} from "../terminal-runtimes/index.js";
import type { StoredTopic, Topics } from "../topics/index.js";
import { createTerminalEnv } from "./terminal-env.js";
import {
  consumeRestartResumeTargets,
  saveRestartResumeTargets,
  type RestartResumeTarget,
} from "./restart-resume-store.js";

interface SessionsEvents {
  onTopicSessionsChanged(topicId: string): Promise<void>;
}

interface SessionsServices {
  repos: Repos;
  topics: Topics;
  agents: Agents;
  terminalRuntimes: TerminalRuntimes;
  errors: Errors;
}

interface ApiSessionCommon {
  provider: AgentId;
  initialPrompt?: string;
  model?: string;
}

type ApiSessionRequest =
  | (ApiSessionCommon & { kind: "existing-topic"; topicId: string })
  | (ApiSessionCommon & { kind: "new-topic"; repoPath: string; topicName: string });

function applySubOrder<T>(items: readonly T[], subOrder: readonly T[]): T[] {
  const members = new Set(subOrder);
  let index = 0;
  return items.map((item) => (members.has(item) ? subOrder[index++] : item));
}

export class Sessions {
  private readonly activatingSessionIds = new Set<string>();
  private readonly worktreeAddWatchers = new Map<string, WorktreeAddWatcher>();
  private readonly lastTerminalNumbers = new Map<string, number>();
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
        void this.events.onTopicSessionsChanged(info.owner.topicId);
      },
      onExited: (terminalRuntimeId, info) => {
        this.stopWatchingWorktreeAdds(terminalRuntimeId);
        this.handleRuntimeExited(info);
      },
    });
    services.topics.addTopicCloseListener({
      stopProcesses: (topicId) => this.stopTopicRuntimes(topicId),
      onClosed: (topicId) => this.lastTerminalNumbers.delete(topicId),
    });
  }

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
    const topicRuntimes = this.listTopicRuntimes(topicId);
    const terminals: TopicTerminalItem[] = topicRuntimes.flatMap(
      ([terminalRuntimeId, { owner }]) =>
        owner.kind === "terminal" ? [{ terminalRuntimeId, number: owner.number }] : [],
    );
    return {
      topicId,
      terminals,
      tabRuntimeIds: topicRuntimes.map(([terminalRuntimeId]) => terminalRuntimeId),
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

  async createTopicSession(topicId: string, provider: AgentId): Promise<StartedTerminalRuntime> {
    try {
      const topic = this.services.topics.findTopic(topicId);
      if (!topic) {
        throw new Error("This topic no longer exists.");
      }
      const terminalRuntimeId = await this.startNewSession(topic, provider, {});
      return { terminalRuntimeId };
    } finally {
      await this.events.onTopicSessionsChanged(topicId);
    }
  }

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
      await this.startNewSession(topic.data, request.provider, {
        initialPrompt: request.initialPrompt,
        model: request.model,
      });
      await this.events.onTopicSessionsChanged(topic.data.id);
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
      await this.events.onTopicSessionsChanged(topicId);
    }
  }

  saveActiveSessionsForRestart(): void {
    const targets: RestartResumeTarget[] = [];
    for (const info of this.services.terminalRuntimes.getInfos().values()) {
      if (info.owner.kind !== "session" || info.provider === null || info.agentSessionId === null) {
        continue;
      }
      const { topicId, sessionId } = info.owner;
      const session = this.services.topics
        .findTopic(topicId)
        ?.sessions.find((entry) => entry.sessionId === sessionId);
      if (!session || session.agentSessionId === null) {
        continue;
      }
      targets.push({ topicId, sessionId });
    }
    try {
      saveRestartResumeTargets(targets);
    } catch (error) {
      this.services.errors.recordAppWarning(this.services.errors.formatAppError(error));
    }
  }

  async resumeRestartSessions(): Promise<void> {
    const consumed = consumeRestartResumeTargets();
    if (consumed.kind === "none" || consumed.kind === "expired") {
      return;
    }
    if (consumed.kind === "invalid") {
      this.services.errors.recordAppWarning(this.services.errors.formatAppError(consumed.error));
      return;
    }

    const targetsByTopic = new Map<string, string[]>();
    for (const { topicId, sessionId } of consumed.targets) {
      const sessionIds = targetsByTopic.get(topicId);
      if (sessionIds) {
        sessionIds.push(sessionId);
      } else {
        targetsByTopic.set(topicId, [sessionId]);
      }
    }

    await Promise.all(
      [...targetsByTopic].map(async ([topicId, sessionIds]) => {
        try {
          await Promise.all(
            sessionIds.map((sessionId) => this.resumeRestartTarget(topicId, sessionId)),
          );
          this.reorderTopicSessionRuntimes(topicId, sessionIds);
        } finally {
          await this.events.onTopicSessionsChanged(topicId);
        }
      }),
    );
  }

  async detachTopicSession(topicId: string, sessionId: string): Promise<void> {
    if (this.services.terminalRuntimes.findSessionRuntime(topicId, sessionId)) {
      throw new Error("This session is still running. Exit it in the terminal before detaching.");
    }
    this.forgetSession(topicId, sessionId);
    await this.events.onTopicSessionsChanged(topicId);
  }

  async reorderTopicSessions(topicId: string, sessionIds: string[]): Promise<void> {
    const updated = this.services.topics.updateTopicSessions(topicId, (sessions) => {
      const byId = new Map(sessions.map((session) => [session.sessionId, session]));
      const reordered = sessionIds.flatMap((sessionId) => byId.get(sessionId) ?? []);
      return reordered.length === sessions.length && new Set(sessionIds).size === sessionIds.length
        ? reordered
        : null;
    });
    if (!updated) {
      return;
    }
    this.reorderTopicSessionRuntimes(topicId, sessionIds);
    await this.events.onTopicSessionsChanged(topicId);
  }

  async reorderTopicTabs(topicId: string, terminalRuntimeIds: TerminalRuntimeId[]): Promise<void> {
    const infoByRuntimeId = new Map(this.listTopicRuntimes(topicId));
    if (
      terminalRuntimeIds.length !== infoByRuntimeId.size ||
      new Set(terminalRuntimeIds).size !== terminalRuntimeIds.length ||
      !terminalRuntimeIds.every((id) => infoByRuntimeId.has(id))
    ) {
      return;
    }
    this.services.terminalRuntimes.reorderTerminalRuntimes(terminalRuntimeIds);
    const nextActiveSessionIds = terminalRuntimeIds.flatMap((id) => {
      const info = infoByRuntimeId.get(id);
      return info?.owner.kind === "session" ? [info.owner.sessionId] : [];
    });
    this.services.topics.updateTopicSessions(topicId, (sessions) => {
      const byId = new Map(sessions.map((session) => [session.sessionId, session]));
      const nextSessionIds = applySubOrder(
        sessions.map((session) => session.sessionId),
        nextActiveSessionIds,
      );
      return nextSessionIds.flatMap((id) => byId.get(id) ?? []);
    });
    await this.events.onTopicSessionsChanged(topicId);
  }

  async openTopicTerminal(topicId: string): Promise<StartedTerminalRuntime> {
    const topic = this.services.topics.findTopic(topicId);
    if (!topic) {
      throw new Error("This topic no longer exists.");
    }
    const repo = this.findTopicRepo(topic);
    const number = (this.lastTerminalNumbers.get(topicId) ?? 0) + 1;
    this.lastTerminalNumbers.set(topicId, number);
    const { terminalRuntimeId } = await this.startTopicRuntime(repo, {
      cwd: repo.repoPath,
      info: {
        owner: { kind: "terminal", topicId, number },
        provider: null,
        agentSessionId: null,
        startedAt: Date.now(),
      },
    });
    await this.events.onTopicSessionsChanged(topicId);
    return { terminalRuntimeId };
  }

  private listTopicRuntimes(topicId: string): Array<[TerminalRuntimeId, TerminalRuntimeInfo]> {
    return [...this.services.terminalRuntimes.getInfos()].filter(
      ([, { owner }]) => owner.topicId === topicId,
    );
  }

  private reorderTopicSessionRuntimes(topicId: string, sessionIds: readonly string[]): void {
    const topicRuntimes = this.listTopicRuntimes(topicId);
    const runtimeIdBySessionId = new Map(
      topicRuntimes.flatMap(([terminalRuntimeId, { owner }]) =>
        owner.kind === "session" ? [[owner.sessionId, terminalRuntimeId] as const] : [],
      ),
    );
    const orderedSessionRuntimes = sessionIds.flatMap(
      (sessionId) => runtimeIdBySessionId.get(sessionId) ?? [],
    );
    this.services.terminalRuntimes.reorderTerminalRuntimes(
      applySubOrder(
        topicRuntimes.map(([terminalRuntimeId]) => terminalRuntimeId),
        orderedSessionRuntimes,
      ),
    );
  }

  private findTopicRepo(topic: StoredTopic): { repoPath: string } {
    const repo = this.services.repos.findById(topic.repoId);
    if (!repo) {
      throw new Error("This repository is no longer registered in Yuru.");
    }
    return repo;
  }

  private async resolveApiTopic(
    request: ApiSessionRequest,
  ): Promise<Result<StoredTopic, { message: string }>> {
    if (request.kind === "existing-topic") {
      const topic = this.services.topics.findTopic(request.topicId);
      return topic ? ok(topic) : fail({ message: "The topic of this session no longer exists." });
    }
    const repo = this.services.repos.findByPath(request.repoPath);
    if (!repo) {
      return fail({
        message: `"${request.repoPath}" is not a repository registered in Yuru.`,
      });
    }
    const created = await this.services.topics.createTopic(repo.id, request.topicName.trim());
    const topic = created.ok ? this.services.topics.findTopic(created.data.topicId) : null;
    return topic ? ok(topic) : fail({ message: "Could not create a topic for this session." });
  }

  private async startNewSession(
    topic: StoredTopic,
    provider: AgentId,
    options: { initialPrompt?: string; model?: string },
  ): Promise<string> {
    const repo = this.findTopicRepo(topic);
    const agent = this.services.agents.getAgent(provider);
    const sessionId = randomUUID();
    const launch = await agent.createSessionLaunch({
      sessionId,
      repoPath: repo.repoPath,
      ...options,
    });
    this.services.topics.updateTopicSessions(topic.id, (sessions) => [
      ...sessions,
      { sessionId, provider, agentSessionId: null, cwd: launch.cwd },
    ]);
    const info: TerminalRuntimeInfo = {
      owner: { kind: "session", topicId: topic.id, sessionId },
      provider,
      agentSessionId: null,
      startedAt: Date.now(),
    };
    let started;
    try {
      started = await this.startTopicRuntime(repo, {
        cwd: launch.cwd,
        startupCommand: {
          command: agent.command,
          args: launch.args,
          launchLabel: "Failed to start session",
        },
        info,
      });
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

  private async resumeRestartTarget(topicId: string, sessionId: string): Promise<void> {
    const session = this.services.topics
      .findTopic(topicId)
      ?.sessions.find((entry) => entry.sessionId === sessionId);
    const command = session ? this.services.agents.getAgent(session.provider).command : undefined;
    try {
      await this.resumeSession(topicId, sessionId);
    } catch (error) {
      this.services.errors.recordAppWarning(
        this.services.errors.formatAppError(error, command ? { command } : undefined),
      );
    }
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
        sessionId: session.sessionId,
        agentSessionId: session.agentSessionId,
        cwd: session.cwd,
        repoPath: repo.repoPath,
      });
      const { terminalRuntimeId } = await this.startTopicRuntime(repo, {
        cwd: launch.cwd,
        startupCommand: {
          command: agent.command,
          args: launch.args,
          launchLabel: "Failed to resume session",
        },
        info: {
          owner: { kind: "session", topicId, sessionId },
          provider: session.provider,
          agentSessionId: session.agentSessionId,
          startedAt: Date.now(),
        },
      });
      return ok({ terminalRuntimeId });
    } finally {
      this.activatingSessionIds.delete(sessionId);
    }
  }

  private async startTopicRuntime(
    repo: { repoPath: string },
    request: Omit<TerminalLaunchRequest, "env">,
  ) {
    const { topicId } = request.info.owner;
    const watcher = await this.watchWorktreeAdds(topicId);
    let started;
    try {
      started = this.services.terminalRuntimes.startTerminal({
        ...request,
        env: createTerminalEnv(process.env, this.services.agents.listAgents(), {
          ...this.terminalEnv,
          repoPath: repo.repoPath,
          topicId,
          gitTraceEndpoint: watcher?.endpoint ?? null,
        }),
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
    void this.events.onTopicSessionsChanged(topicId);
  }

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
    void this.events.onTopicSessionsChanged(info.owner.topicId);
  }

  private forgetSession(topicId: string, sessionId: string): void {
    this.services.topics.updateTopicSessions(topicId, (sessions) =>
      sessions.filter((session) => session.sessionId !== sessionId),
    );
  }

  private async stopTopicRuntimes(topicId: string): Promise<void> {
    await Promise.all(
      [...this.services.terminalRuntimes.getInfos()]
        .filter(([, info]) => info.owner.topicId === topicId)
        .map(([terminalRuntimeId]) =>
          this.services.terminalRuntimes.killTerminalRuntime(terminalRuntimeId),
        ),
    );
  }
}
