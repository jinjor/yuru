import type { PendingSession } from "../../../src/main/agents/agent.ts";

// agent の初期化が端末について使うのは、終了したか、書き込み、画面の読み取りだけなので、
// 本物の端末の代わりに、その 3 つだけを持つものを渡す。テストは exited を書き換えて終了させる。
export interface FakePtyTerminal {
  exited: boolean;
  hasExited(): boolean;
  write(data: string): void;
  serializeScreen(): Promise<string>;
}

export function fakePtyTerminal(
  fields: Partial<Omit<FakePtyTerminal, "hasExited">> = {},
): FakePtyTerminal {
  const fake: FakePtyTerminal = {
    exited: false,
    write() {},
    serializeScreen: async () => "",
    ...fields,
    hasExited: () => fake.exited,
  };
  return fake;
}

// 起動中の agent の session。
export function fakePendingSession(
  fields: Partial<Omit<PendingSession, "ptyTerminal">> & { ptyTerminal?: FakePtyTerminal },
): PendingSession {
  const { ptyTerminal = fakePtyTerminal(), ...rest } = fields;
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
    startupSettled: false,
    startupFailureReported: false,
    ...rest,
    ptyTerminal: ptyTerminal as unknown as PendingSession["ptyTerminal"],
  };
}
