import { randomUUID } from "crypto";
import { setTimeout as setTimeoutPromise } from "node:timers/promises";
import type {
  AgentActivityState,
  SessionProvider,
  TerminalRuntimeId,
} from "../../../../shared/sessions.js";
import { PtyTerminal } from "../../../infra/terminal/pty-terminal.js";
import {
  submitTerminalInput,
  type SubmitTerminalInputOptions,
} from "../../../infra/terminal/terminal-input.js";
import type { Agents } from "../../agents/index.js";
import type { AppError, Errors } from "../../errors/index.js";
import { loadStoredSessionPreview } from "../suggested.js";
import { isCursorPositionQuery, isCursorPositionReport } from "./cursor-position.js";
import {
  createTerminalRuntime,
  type PendingTerminal,
  type SessionMonitorState,
  type TerminalLaunchRequest,
  type TerminalRuntime,
  type TerminalRuntimeInfo,
  type TerminalRuntimeKind,
} from "./runtime.js";
import { createInteractiveShellLaunchCommand } from "./shell-launch.js";

const STARTUP_OUTPUT_LIMIT = 4000;
const ESCAPE = "\u001b";
const CLEAR_LINE = "\u0015";
// Esc で選択肢を閉じた後、TUI が入力欄を描き直すまでの待ち。実機で確かめた間隔。
const RESUME_KEY_SETTLE_MS = 2_500;

// 起動からこの時間が経つまでに終了したら起動の失敗とみなし、それまでの出力をエラーに添える。
const STARTUP_SETTLE_MS = 1500;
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
  if (exitCode !== 0) {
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
  onPtyData(terminalRuntimeId: string, data: string): void;
  // runtime が終わった。info は終わる直前の値。
  onTerminalRuntimeExited(terminalRuntimeId: string, info: TerminalRuntimeInfo): void;
  // 監視が、agent の runtime の活動状態か preview の変化を見つけた。
  onActivityOrPreviewChanged(info: TerminalRuntimeInfo): void;
  // 監視の 1 回分の確認が済んだ。agent の runtime が動いている間だけ届く。
  onSessionMonitorTicked(): void;
}

// 動いている端末 (terminal runtime) の一覧。PTY を起動して登録し、入出力と表示との接続を
// 中継し、終わったら片付ける。agent の runtime は 1 秒ごとに監視し、活動状態と preview の
// 変化を知らせる。
export class TerminalRuntimes {
  private readonly runtimes = new Map<TerminalRuntimeId, TerminalRuntime>();
  // 起動したが、まだ登録していない PTY。アプリの終了時には、これも止める。
  private readonly pendingPtyTerminals = new Set<PtyTerminal>();
  private sessionMonitorTimer: ReturnType<typeof setInterval> | null = null;
  private readonly events: TerminalRuntimesEvents;
  private readonly services: { agents: Agents; errors: Errors };

  constructor(events: TerminalRuntimesEvents, services: { agents: Agents; errors: Errors }) {
    this.events = events;
    this.services = services;
  }

  // PTY を起動する。登録するまでは runtime の一覧に載らない。
  launch(request: TerminalLaunchRequest): PendingTerminal {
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
    }, STARTUP_SETTLE_MS);

    ptyTerminal.onData((data: string) => {
      if (!pending.startupSettled) {
        pending.startupOutput = appendStartupOutput(pending.startupOutput, data);
      }
      const runtime = this.runtimes.get(pending.terminalRuntimeId);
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
      this.events.onPtyData(pending.terminalRuntimeId, data);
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
      const runtime = this.runtimes.get(pending.terminalRuntimeId);
      if (!runtime) {
        return;
      }
      this.runtimes.delete(pending.terminalRuntimeId);
      this.events.onTerminalRuntimeExited(pending.terminalRuntimeId, runtime.info);
    });

    return pending;
  }

  register(pending: PendingTerminal, info: TerminalRuntimeInfo): void {
    this.pendingPtyTerminals.delete(pending.ptyTerminal);
    this.runtimes.set(pending.terminalRuntimeId, createTerminalRuntime(pending.ptyTerminal, info));
    if (info.provider !== null) {
      this.ensureSessionMonitor();
    }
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

  // agent の runtime の活動状態。
  getActivityStates(): Map<TerminalRuntimeId, AgentActivityState> {
    const states = new Map<TerminalRuntimeId, AgentActivityState>();
    for (const [terminalRuntimeId, runtime] of this.runtimes) {
      if (runtime.info.provider) {
        states.set(terminalRuntimeId, this.resolveActivityState(runtime));
      }
    }
    return states;
  }

  // attach 登録から serialize 開始までを同期的に行うことで、attach 前に届いた出力は
  // 必ず復元スナップショットに、attach 後に届いた出力は必ず pendingChunks に入る。
  async attach(terminalRuntimeId: string): Promise<string> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return "";
    }
    runtime.attachment = { ready: false, pendingChunks: [] };
    return runtime.ptyTerminal.serializeScreen();
  }

  // 端末の表示の準備ができた。それまでに溜まった出力をまとめて送る。
  ready(terminalRuntimeId: string): void {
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

  detach(terminalRuntimeId: string): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.attachment = null;
    }
  }

  write(terminalRuntimeId: string, data: Uint8Array): void {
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

  resize(terminalRuntimeId: string, cols: number, rows: number): void {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (runtime) {
      runtime.ptyTerminal.resize(cols, rows);
      runtime.lastInputAt = Date.now();
    }
  }

  // 入力を送信する。runtime が無ければ送らずに false を返す。
  async submitInput(
    terminalRuntimeId: string,
    input: string,
    options: SubmitTerminalInputOptions,
  ): Promise<boolean> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return false;
    }
    runtime.lastInputAt = Date.now();
    return runtime.ptyTerminal.submitInput(input, options);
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

  async kill(terminalRuntimeId: string): Promise<void> {
    const runtime = this.runtimes.get(terminalRuntimeId);
    if (!runtime) {
      return;
    }
    await killPtyAndWait(runtime.ptyTerminal);
  }

  // 登録前のものも含めて、すべての PTY を止める。止めた runtime の終了は知らせない。
  async stop(): Promise<void> {
    const ptyTerminals = [
      ...[...this.runtimes.values()].map((runtime) => runtime.ptyTerminal),
      ...this.pendingPtyTerminals.values(),
    ];
    this.runtimes.clear();
    this.pendingPtyTerminals.clear();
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
        .get(runtime.info.provider)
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
        this.events.onActivityOrPreviewChanged(info);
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
      return;
    }
    this.events.onSessionMonitorTicked();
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
      const runtime = this.runtimes.get(terminalRuntimeId);
      if (runtime) {
        this.events.onActivityOrPreviewChanged(runtime.info);
      }
    } finally {
      state.checkingPreview = false;
    }
  }
}
