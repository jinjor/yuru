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
  type SessionMonitorState,
  type StartedTerminal,
  type TerminalLaunchRequest,
  type TerminalRuntime,
  type TerminalRuntimeInfo,
  type TerminalRuntimeKind,
  type TerminalStartupCommand,
} from "./runtime.js";
import { createInteractiveShellLaunchCommand } from "./shell-launch.js";

// 終了を報告する時に添える出力の長さ。直近の出力をこの文字数だけ残しておく。
const RECENT_OUTPUT_LIMIT = 4000;
const ESCAPE = "\u001b";
const CLEAR_LINE = "\u0015";
// Esc で選択肢を閉じた後、TUI が入力欄を描き直すまでの待ち。実機で確かめた間隔。
const RESUME_KEY_SETTLE_MS = 2_500;

const OUTPUT_ACTIVE_GRACE_MS = 1500;
// フォーカス・リサイズ・キー入力で、agent の TUI は描き直す。その描き直しも PTY の出力だが、
// agent の作業ではなく、こちらが端末に触れたことへの反応にすぎない。そのため、書き込みや
// リサイズからこの時間内に届いた出力は数えず、agent が自分から出す出力 (スピナーなど) だけを
// 作業中とみなす。
const OUTPUT_REACTION_WINDOW_MS = 1000;
const SESSION_MONITOR_INTERVAL_MS = 1000;
// アプリの終了時は、すべての PTY に SIGHUP を送り、node-pty が子プロセスの後始末を終えるのを
// 待ってからプロセスを閉じる。待たないと、環境の片付け中に node-pty のネイティブの exit
// コールバックが走り、異常終了する。SIGHUP を無視する子プロセスには、この猶予の後に SIGKILL を
// 送り、終了が止まらないようにする。
const PTY_SHUTDOWN_GRACE_MS = 2000;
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

// agent のコマンドが、Yuru が止めたのではなく異常終了した。cause は、終わる直前の出力の
// 最後の数行。
class AbnormalAgentExitError extends Error {
  constructor(message: string, outputSummary: string | undefined) {
    super(message, { cause: outputSummary });
    this.name = "AbnormalAgentExitError";
  }
}

// 127 と 126 は、シェルが agent のコマンドを実行できなかった時の終了コード。それ以外は agent
// 自身が異常な終わり方をした。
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

// node-pty が子プロセスの後始末を終えて exit を出したら解決する。まず SIGHUP を送り、猶予を
// 過ぎても子プロセスが残っていれば SIGKILL を送る。これで、SIGHUP を無視する子プロセスが
// いても止まらずに、node-pty の後始末を待てる。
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

// 今の出力が、agent が自分で動いたものではなく、こちらの書き込みやリサイズへの反応として
// 描き直したものらしい間は true。
function isReactingToInput(runtime: TerminalRuntime): boolean {
  return (
    runtime.lastInputAt !== null && Date.now() - runtime.lastInputAt < OUTPUT_REACTION_WINDOW_MS
  );
}

interface TerminalRuntimesEvents {
  ptyData(terminalRuntimeId: string, data: string): void;
  terminalRuntimeExited(terminalRuntimeId: string): void;
}

// runtime の変化の知らせを受ける。動いている端末に結びつくものを持つ service が、作られたときに頼む。
interface TerminalRuntimeListener {
  // 監視が、agent の runtime の活動状態か preview の変化を見つけた。
  onActivityOrPreviewChanged?: (info: TerminalRuntimeInfo) => void;
  // runtime が終わった。info は終わる直前の値。
  onExited?: (terminalRuntimeId: string, info: TerminalRuntimeInfo) => void;
}

// 動いている端末 (terminal runtime) の一覧。PTY を起動して登録し、入出力と表示との接続を
// 中継し、終わったら片付ける。agent の runtime は 1 秒ごとに監視し、活動状態と preview の
// 変化を知らせる。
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

  // PTY を起動し、runtime として登録する。
  startTerminal(request: TerminalLaunchRequest): StartedTerminal {
    const { info, startupCommand } = request;
    const runtimeKind: TerminalRuntimeKind = info.provider ?? "standalone";
    const terminalRuntimeId = createTerminalRuntimeId(runtimeKind);
    const launchCommand = createInteractiveShellLaunchCommand(request.env, startupCommand);
    const ptyTerminal = new PtyTerminal(launchCommand.command, launchCommand.args, {
      cwd: request.cwd,
      env: request.env,
      cols: 80,
      rows: 24,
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
      const attachment = runtime.attachment;
      if (!attachment) {
        return;
      }
      if (!attachment.ready) {
        attachment.pendingChunks.push(data);
        return;
      }
      this.events.ptyData(terminalRuntimeId, data);
    });

    ptyTerminal.onExit(({ exitCode, signal }) => {
      const killRequested = ptyTerminal.wasKillRequested();
      console.info("[Yuru] terminal process exited", {
        terminalRuntimeId,
        command: startupCommand?.command ?? launchCommand.command,
        launchCwd: request.cwd,
        worktreePath: info.launchWorktreePath,
        exitCode,
        signal,
        killRequested,
      });
      // 知らせるのは、agent のコマンドを起動した端末だけ。standalone terminal のシェルは、
      // 最後に実行したコマンドの終了コードで終わるので、0 以外でも異常とは限らない。Yuru が
      // 止めた終了も知らせない。
      if (startupCommand && !killRequested && isAbnormalExit(exitCode, signal)) {
        this.services.errors.recordAppError(
          this.services.errors.toAppError(
            createAbnormalAgentExitError(startupCommand, recentOutput, exitCode, signal),
          ),
        );
      }
      const runtime = this.runtimes.get(terminalRuntimeId);
      if (!runtime) {
        return;
      }
      this.runtimes.delete(terminalRuntimeId);
      this.events.terminalRuntimeExited(terminalRuntimeId);
      for (const listener of this.listeners) {
        listener.onExited?.(terminalRuntimeId, runtime.info);
      }
    });

    this.runtimes.set(terminalRuntimeId, createTerminalRuntime(ptyTerminal, info));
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

  // 動いている runtime と、それで何が動いているか。
  getInfos(): Map<TerminalRuntimeId, TerminalRuntimeInfo> {
    return new Map(
      [...this.runtimes].map(([terminalRuntimeId, { info }]) => [terminalRuntimeId, info]),
    );
  }

  // agent の session を動かしている runtime と、その活動状態。動いていなければ null。
  findAgentSessionRuntime(
    provider: AgentId,
    agentSessionId: string,
  ): { terminalRuntimeId: TerminalRuntimeId; activityState: AgentActivityState } | null {
    for (const [terminalRuntimeId, runtime] of this.runtimes) {
      if (runtime.info.provider === provider && runtime.info.agentSessionId === agentSessionId) {
        return { terminalRuntimeId, activityState: this.resolveActivityState(runtime) };
      }
    }
    return null;
  }

  // session ID がまだ分かっていない agent の runtime と、その活動状態。起動した順に並ぶ。
  listUnresolvedAgentRuntimes(): {
    terminalRuntimeId: TerminalRuntimeId;
    provider: AgentId;
    launchWorktreePath: string;
    activityState: AgentActivityState;
  }[] {
    const unresolvedRuntimes = [];
    for (const [terminalRuntimeId, runtime] of this.runtimes) {
      if (runtime.info.provider !== null && runtime.info.agentSessionId === null) {
        unresolvedRuntimes.push({
          terminalRuntimeId,
          provider: runtime.info.provider,
          launchWorktreePath: runtime.info.launchWorktreePath,
          activityState: this.resolveActivityState(runtime),
        });
      }
    }
    return unresolvedRuntimes;
  }

  // 更新のための再起動が止めてしまう作業があるか。動いている agent の活動状態で決まる。
  hasWorkingAgent(): boolean {
    return [...this.runtimes.values()].some(
      (runtime) =>
        runtime.info.provider !== null && this.resolveActivityState(runtime) === "working",
    );
  }

  // session ID が分かっている agent の runtime と、そこで動いている session。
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

  // attach 登録から serialize 開始までを同期的に行うことで、attach 前に届いた出力は
  // 必ず復元スナップショットに、attach 後に届いた出力は必ず pendingChunks に入る。
  async attachPty(terminalRuntimeId: string): Promise<string> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return "";
    }
    runtime.attachment = { ready: false, pendingChunks: [] };
    return runtime.ptyTerminal.serializeScreen();
  }

  // 端末の表示の準備ができた。それまでに溜まった出力をまとめて送る。
  readyPty(terminalRuntimeId: string): void {
    const attachment = this.runtimes.get(terminalRuntimeId)?.attachment;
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
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.attachment = null;
    }
  }

  writePty(terminalRuntimeId: string, data: Uint8Array): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.ptyTerminal.write(Buffer.from(data));
      // xterm の onData はキー入力だけでなく、TUI からの問い合わせに対する端末応答も
      // 流す。後者まで入力扱いすると、その直後の agent 出力を再描画として除外してしまう。
      if (!isCursorPositionReport(data)) {
        runtime.lastInputAt = Date.now();
      }
    }
  }

  resizePty(terminalRuntimeId: string, cols: number, rows: number): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.ptyTerminal.resize(cols, rows);
      runtime.lastInputAt = Date.now();
    }
  }

  // 選択肢が出ている可能性があるので、まず Esc で閉じてから送る。Esc はどの agent でも
  // キャンセル側にしか倒れず、承認はしない。Esc は入力欄を消さないので、人が打ちかけて
  // いた文字に続きが繋がらないよう Ctrl+U で消してから入力する。
  async clearAndSubmitInput(terminalRuntimeId: string, input: string): Promise<void> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return;
    }
    // 送った直後に PTY が死ぬこともあるので、書き込みのたびに生死を見る。
    const writer = {
      write: (data: string) => {
        if (this.runtimes.has(terminalRuntimeId)) {
          runtime.ptyTerminal.write(data);
        }
      },
    };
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

  // すべての PTY を止める。止めた runtime の終了は知らせない。
  async stopAllTerminalRuntimes(): Promise<void> {
    const ptyTerminals = [...this.runtimes.values()].map((runtime) => runtime.ptyTerminal);
    this.runtimes.clear();
    this.stopSessionMonitor();
    await Promise.all(ptyTerminals.map((ptyTerminal) => killPtyAndWait(ptyTerminal)));
  }

  // 少し前に端末の出力があれば、ふつうは agent が作業中。端末のタイトルや画面に状態が
  // はっきり出る provider は、それで判定する。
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

  // 動作中セッションの活動状態とプレビューを確認し、変化を見つけたら知らせる。renderer が
  // 取りに来るのは初期表示だけで、以降の更新はこの知らせを受けた push で届く。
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
      // working 中はログが伸びるので毎 tick 確認する。working → waiting の遷移直後の
      // 1 回は、ターン終了時に書かれた最後のメッセージを取りこぼさないための確認。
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
