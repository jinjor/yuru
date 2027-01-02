import { randomUUID } from "crypto";
import { setTimeout as setTimeoutPromise } from "node:timers/promises";
import type { AgentActivityState, TerminalRuntimeId } from "../../../shared/terminal-runtimes.js";
import type { AgentId } from "../../../shared/agents.js";
import { PtyTerminal } from "../../infra/terminal/pty-terminal.js";
import { submitTerminalInput } from "../../infra/terminal/terminal-input.js";
import type { Agents } from "../agents/index.js";
import type { Errors } from "../errors/index.js";
import { isCursorPositionQuery, isCursorPositionReport } from "./cursor-position.js";
import {
  createTerminalRuntime,
  type PtySize,
  type SessionMonitorState,
  type StartedTerminal,
  type TerminalLaunchRequest,
  type TerminalRuntime,
  type TerminalRuntimeInfo,
  type TerminalRuntimeKind,
  type TerminalStartupCommand,
} from "./runtime.js";
import { createInteractiveShellLaunchCommand } from "./shell-launch.js";

const INITIAL_SIZE: PtySize = { cols: 80, rows: 24 };
const RECENT_OUTPUT_LIMIT = 4000;
const ESCAPE = "\u001b";
const CLEAR_LINE = "\u0015";
const RESUME_KEY_SETTLE_MS = 2_500;

const OUTPUT_ACTIVE_GRACE_MS = 1500;
const OUTPUT_REACTION_WINDOW_MS = 1000;
const SESSION_MONITOR_INTERVAL_MS = 1000;
const PTY_SHUTDOWN_GRACE_MS = 2000;
const FULL_REDRAW_ROWS = 4_000;
const REDRAW_QUIET_MS = 150;
const REDRAW_LIMIT_MS = 1_500;
const ANSI_ESCAPE_PATTERN = new RegExp(`${ESCAPE}\\[[0-9;]*[A-Za-z]`, "g");

function createTerminalRuntimeId(kind: TerminalRuntimeKind): string {
  return `${kind}:runtime:${randomUUID()}`;
}

function appendRecentOutput(existing: string, chunk: string): string {
  const combined = `${existing}${chunk}`;
  if (combined.length <= RECENT_OUTPUT_LIMIT) {
    return combined;
  }
  return combined.slice(-RECENT_OUTPUT_LIMIT);
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_ESCAPE_PATTERN, "");
}

function summarizeOutput(output: string): string | undefined {
  const cleaned = stripAnsi(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (cleaned.length === 0) {
    return undefined;
  }
  return cleaned.slice(-3).join(" ");
}

function isAbnormalExit(exitCode: number, signal?: number): boolean {
  return exitCode !== 0 || (signal ?? 0) > 0;
}

class AbnormalAgentExitError extends Error {
  constructor(message: string, outputSummary: string | undefined) {
    super(message, { cause: outputSummary });
    this.name = "AbnormalAgentExitError";
  }
}

function createAbnormalAgentExitError(
  startupCommand: TerminalStartupCommand,
  recentOutput: string,
  exitCode: number,
  signal?: number,
): AbnormalAgentExitError {
  const outputSummary = summarizeOutput(recentOutput);
  if (exitCode === 127) {
    return new AbnormalAgentExitError(
      `${startupCommand.launchLabel}. Yuru could not find a command needed to launch ${startupCommand.command}.`,
      outputSummary,
    );
  }
  if (exitCode === 126) {
    return new AbnormalAgentExitError(
      `${startupCommand.launchLabel}. Yuru found ${startupCommand.command}, but could not execute it.`,
      outputSummary,
    );
  }
  if ((signal ?? 0) > 0) {
    return new AbnormalAgentExitError(
      `${startupCommand.command} was terminated by signal ${signal}.`,
      outputSummary,
    );
  }
  return new AbnormalAgentExitError(
    `${startupCommand.command} exited with code ${exitCode}.`,
    outputSummary,
  );
}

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

function isOutputActive(runtime: TerminalRuntime): boolean {
  return (
    runtime.lastOutputAt !== null && Date.now() - runtime.lastOutputAt < OUTPUT_ACTIVE_GRACE_MS
  );
}

function isReactingToInput(runtime: TerminalRuntime): boolean {
  return (
    runtime.lastInputAt !== null && Date.now() - runtime.lastInputAt < OUTPUT_REACTION_WINDOW_MS
  );
}

interface TerminalRuntimesEvents {
  onPtyData(terminalRuntimeId: string, data: string): void;
  onTerminalRuntimeExited(terminalRuntimeId: string): void;
}

interface TerminalRuntimeListener {
  onOutput?: (terminalRuntimeId: string, data: string) => void;
  onActivityOrPreviewChanged?: (info: TerminalRuntimeInfo) => void;
  onExited?: (terminalRuntimeId: string, info: TerminalRuntimeInfo) => void;
}

async function waitForRedraw(ptyTerminal: PtyTerminal): Promise<boolean> {
  const startedAt = Date.now();
  const output = { count: 0 };
  const listener = ptyTerminal.onData(() => {
    output.count += 1;
  });
  let previousCount = 0;
  while (Date.now() - startedAt < REDRAW_LIMIT_MS) {
    await setTimeoutPromise(REDRAW_QUIET_MS);
    if (output.count > 0 && output.count === previousCount) {
      break;
    }
    previousCount = output.count;
  }
  listener.dispose();
  return output.count > 0;
}

export class TerminalRuntimes {
  private readonly runtimes = new Map<TerminalRuntimeId, TerminalRuntime>();
  private sessionMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private readonly listeners: TerminalRuntimeListener[] = [];
  private readonly events: TerminalRuntimesEvents;
  private readonly services: { agents: Agents; errors: Errors };

  constructor(events: TerminalRuntimesEvents, services: { agents: Agents; errors: Errors }) {
    this.events = events;
    this.services = services;
  }

  addTerminalRuntimeListener(listener: TerminalRuntimeListener): void {
    this.listeners.push(listener);
  }

  startTerminal(request: TerminalLaunchRequest): StartedTerminal {
    const { info, startupCommand } = request;
    const runtimeKind: TerminalRuntimeKind = info.provider ?? "standalone";
    const terminalRuntimeId = createTerminalRuntimeId(runtimeKind);
    const launchCommand = createInteractiveShellLaunchCommand(request.env, startupCommand);
    const ptyTerminal = new PtyTerminal(launchCommand.command, launchCommand.args, {
      cwd: request.cwd,
      env: request.env,
      ...INITIAL_SIZE,
    });
    let recentOutput = "";

    ptyTerminal.onData((data: string) => {
      recentOutput = appendRecentOutput(recentOutput, data);
      const runtime = this.runtimes.get(terminalRuntimeId);
      if (!runtime) {
        return;
      }
      if (!isCursorPositionQuery(data) && !isReactingToInput(runtime)) {
        runtime.lastOutputAt = Date.now();
      }
      for (const listener of this.listeners) {
        listener.onOutput?.(terminalRuntimeId, data);
      }
      const attachment = runtime.attachment;
      if (!attachment) {
        return;
      }
      if (!attachment.ready) {
        attachment.pendingChunks.push(data);
        return;
      }
      this.events.onPtyData(terminalRuntimeId, data);
    });

    ptyTerminal.onExit(({ exitCode, signal }) => {
      const killRequested = ptyTerminal.wasKillRequested();
      console.info("[Yuru] terminal process exited", {
        terminalRuntimeId,
        command: startupCommand?.command ?? launchCommand.command,
        launchCwd: request.cwd,
        owner: info.owner,
        exitCode,
        signal,
        killRequested,
      });
      if (startupCommand && !killRequested && isAbnormalExit(exitCode, signal)) {
        this.services.errors.recordAppError(
          this.services.errors.formatAppError(
            createAbnormalAgentExitError(startupCommand, recentOutput, exitCode, signal),
          ),
        );
      }
      const runtime = this.runtimes.get(terminalRuntimeId);
      if (!runtime) {
        return;
      }
      this.runtimes.delete(terminalRuntimeId);
      this.events.onTerminalRuntimeExited(terminalRuntimeId);
      for (const listener of this.listeners) {
        listener.onExited?.(terminalRuntimeId, runtime.info);
      }
    });

    this.runtimes.set(terminalRuntimeId, createTerminalRuntime(ptyTerminal, info, INITIAL_SIZE));
    if (info.provider !== null) {
      this.ensureSessionMonitor();
    }
    return { terminalRuntimeId, terminal: ptyTerminal, pid: ptyTerminal.getPid() };
  }

  setAgentSessionId(terminalRuntimeId: string, agentSessionId: string): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime && runtime.info.provider !== null) {
      runtime.info = { ...runtime.info, agentSessionId };
    }
  }

  getInfos(): Map<TerminalRuntimeId, TerminalRuntimeInfo> {
    return new Map(
      [...this.runtimes].map(([terminalRuntimeId, { info }]) => [terminalRuntimeId, info]),
    );
  }

  reorderTerminalRuntimes(terminalRuntimeIds: readonly TerminalRuntimeId[]): boolean {
    const unique = new Set(terminalRuntimeIds);
    if (
      unique.size !== terminalRuntimeIds.length ||
      !terminalRuntimeIds.every((id) => this.runtimes.has(id))
    ) {
      return false;
    }
    for (const id of terminalRuntimeIds) {
      const runtime = this.runtimes.get(id);
      if (runtime) {
        this.runtimes.delete(id);
        this.runtimes.set(id, runtime);
      }
    }
    return true;
  }

  findSessionRuntime(
    topicId: string,
    sessionId: string,
  ): { terminalRuntimeId: TerminalRuntimeId; activityState: AgentActivityState } | null {
    for (const [terminalRuntimeId, runtime] of this.runtimes) {
      const { owner } = runtime.info;
      if (owner.kind === "session" && owner.topicId === topicId && owner.sessionId === sessionId) {
        return { terminalRuntimeId, activityState: this.resolveActivityState(runtime) };
      }
    }
    return null;
  }

  hasWorkingAgent(): boolean {
    return [...this.runtimes.values()].some(
      (runtime) =>
        runtime.info.provider !== null && this.resolveActivityState(runtime) === "working",
    );
  }

  getRunningAgentSessions(): Map<TerminalRuntimeId, { provider: AgentId; agentSessionId: string }> {
    const sessions = new Map<TerminalRuntimeId, { provider: AgentId; agentSessionId: string }>();
    for (const [terminalRuntimeId, { info }] of this.runtimes) {
      if (info.provider !== null && info.agentSessionId !== null) {
        sessions.set(terminalRuntimeId, {
          provider: info.provider,
          agentSessionId: info.agentSessionId,
        });
      }
    }
    return sessions;
  }

  async attachPty(terminalRuntimeId: string): Promise<string> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return "";
    }
    runtime.attachment = { ready: false, pendingChunks: [] };
    return runtime.ptyTerminal.serializeScreen();
  }

  markPtyReady(terminalRuntimeId: string): void {
    const attachment = this.runtimes.get(terminalRuntimeId)?.attachment;
    if (!attachment) {
      return;
    }

    attachment.ready = true;
    const pendingChunk = attachment.pendingChunks.join("");
    attachment.pendingChunks = [];
    if (pendingChunk) {
      this.events.onPtyData(terminalRuntimeId, pendingChunk);
    }
  }

  detachPty(terminalRuntimeId: string): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.attachment = null;
    }
  }

  writePty(terminalRuntimeId: string, data: Uint8Array): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.ptyTerminal.write(Buffer.from(data));
      if (!isCursorPositionReport(data)) {
        runtime.lastInputAt = Date.now();
      }
    }
  }

  resizePty(terminalRuntimeId: string, cols: number, rows: number): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.localSize = { cols, rows };
      if (!runtime.sizeOverridden) {
        this.applyPtySize(runtime, runtime.localSize);
      }
    }
  }

  overridePtySize(terminalRuntimeId: string, size: PtySize): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.sizeOverridden = true;
      this.applyPtySize(runtime, size);
    }
  }

  async restorePtySize(terminalRuntimeId: string): Promise<void> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return;
    }
    this.applyPtySize(runtime, { cols: runtime.localSize.cols, rows: FULL_REDRAW_ROWS });
    if (await waitForRedraw(runtime.ptyTerminal)) {
      await runtime.ptyTerminal.clearScrollback();
    }
    if (this.runtimes.get(terminalRuntimeId) === runtime) {
      runtime.sizeOverridden = false;
      this.applyPtySize(runtime, runtime.localSize);
    }
  }

  async captureScreen(terminalRuntimeId: string): Promise<string> {
    return (await this.runtimes.get(terminalRuntimeId)?.ptyTerminal.serializeScreen()) ?? "";
  }

  async submitInput(terminalRuntimeId: string, input: string): Promise<void> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.lastInputAt = Date.now();
      await submitTerminalInput(this.createInputWriter(terminalRuntimeId, runtime), input);
    }
  }

  async clearAndSubmitInput(terminalRuntimeId: string, input: string): Promise<void> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return;
    }
    const writer = this.createInputWriter(terminalRuntimeId, runtime);
    runtime.lastInputAt = Date.now();
    writer.write(ESCAPE);
    await setTimeoutPromise(RESUME_KEY_SETTLE_MS);
    writer.write(CLEAR_LINE);
    await setTimeoutPromise(RESUME_KEY_SETTLE_MS);
    await submitTerminalInput(writer, input);
  }

  async killTerminalRuntime(terminalRuntimeId: string): Promise<void> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return;
    }
    await killPtyAndWait(runtime.ptyTerminal);
  }

  async stopAllTerminalRuntimes(): Promise<void> {
    const ptyTerminals = [...this.runtimes.values()].map((runtime) => runtime.ptyTerminal);
    this.runtimes.clear();
    this.stopSessionMonitor();
    await Promise.all(ptyTerminals.map((ptyTerminal) => killPtyAndWait(ptyTerminal)));
  }

  private applyPtySize(runtime: TerminalRuntime, { cols, rows }: PtySize): void {
    runtime.ptyTerminal.resize(cols, rows);
    runtime.lastInputAt = Date.now();
  }

  private createInputWriter(
    terminalRuntimeId: string,
    runtime: TerminalRuntime,
  ): { write(data: string): void } {
    return {
      write: (data) => {
        if (this.runtimes.has(terminalRuntimeId)) {
          runtime.ptyTerminal.write(data);
        }
      },
    };
  }

  private resolveActivityState(runtime: TerminalRuntime): AgentActivityState {
    if (!runtime.info.provider) {
      return "waiting";
    }
    const ptyTerminal = runtime.ptyTerminal;
    const detectedActivityState =
      this.services.agents
        .getAgent(runtime.info.provider)
        .detectActivityState?.(ptyTerminal.getTitle(), () => ptyTerminal.getVisibleText()) ?? null;
    if (detectedActivityState !== null) {
      return detectedActivityState;
    }
    return isOutputActive(runtime) ? "working" : "waiting";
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

  private handleSessionMonitorTick(): void {
    let hasAgentRuntime = false;
    for (const [terminalRuntimeId, runtime] of this.runtimes) {
      const { info, monitor } = runtime;
      if (!info.provider) {
        continue;
      }
      hasAgentRuntime = true;
      const activityState = this.resolveActivityState(runtime);
      const activityChanged = activityState !== monitor.activityState;
      if (activityChanged) {
        monitor.activityState = activityState;
        this.notifyActivityOrPreviewChanged(info);
      }
      if (monitor.preview === null || activityState === "working" || activityChanged) {
        void this.checkSessionPreview(
          terminalRuntimeId,
          info.provider,
          info.agentSessionId,
          monitor,
        );
      }
    }
    if (!hasAgentRuntime) {
      this.stopSessionMonitor();
    }
  }

  private async checkSessionPreview(
    terminalRuntimeId: string,
    provider: AgentId,
    agentSessionId: string | null,
    state: SessionMonitorState,
  ): Promise<void> {
    if (!agentSessionId || state.checkingPreview) {
      return;
    }
    state.checkingPreview = true;
    try {
      const preview =
        (await this.services.agents.getAgent(provider).loadStoredSessionPreview(agentSessionId))
          ?.lastMessage ?? "";
      if (preview === state.preview) {
        return;
      }
      state.preview = preview;
      const runtime = this.runtimes.get(terminalRuntimeId);
      if (runtime) {
        this.notifyActivityOrPreviewChanged(runtime.info);
      }
    } finally {
      state.checkingPreview = false;
    }
  }

  private notifyActivityOrPreviewChanged(info: TerminalRuntimeInfo): void {
    for (const listener of this.listeners) {
      listener.onActivityOrPreviewChanged?.(info);
    }
  }
}
