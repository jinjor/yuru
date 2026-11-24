import type { PendingSession } from "../../../src/main/agents/agent.ts";

// 起動中の agent の session。agent の初期化が端末について使うのは、書き込みと画面の読み取り
// だけなので、本物の pty と画面の代わりに、その 2 つだけを持つものを渡す。
export function fakePendingSession(
  fields: Partial<Omit<PendingSession, "proc" | "terminalScreen">> & {
    proc?: { write(data: string): void };
    terminalScreen?: { serialize(): Promise<string> };
  },
): PendingSession {
  const { proc = { write() {} }, terminalScreen = { serialize: async () => "" }, ...rest } = fields;
  return {
    provider: "kimi",
    agentSessionId: null,
    existingAgentSessionIds: new Set(),
    initialInput: null,
    initialPrompt: null,
    command: "agent",
    launchCwd: "/",
    launchLabel: "agent",
    startupOutput: "",
    worktreePath: "/",
    terminalRuntimeId: "runtime",
    startedAt: Date.now(),
    exited: false,
    startupSettled: false,
    startupFailureReported: false,
    ...rest,
    proc: proc as unknown as PendingSession["proc"],
    terminalScreen: terminalScreen as unknown as PendingSession["terminalScreen"],
  };
}
