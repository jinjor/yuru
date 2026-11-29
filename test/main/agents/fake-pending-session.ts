import type { PendingSession } from "../../../src/main/agents/agent.ts";

// 本物の端末の代わり。テストは exited を書き換えて終了させる。
export type FakeAgentTerminal = PendingSession["terminal"] & { exited: boolean };

export function fakeAgentTerminal(
  fields: Partial<Omit<FakeAgentTerminal, "hasExited">> = {},
): FakeAgentTerminal {
  const fake: FakeAgentTerminal = {
    exited: false,
    write() {},
    serializeScreen: async () => "",
    ...fields,
    hasExited: () => fake.exited,
  };
  return fake;
}

// 起動した agent の CLI。
export function fakePendingSession(fields: Partial<PendingSession> = {}): PendingSession {
  return {
    terminal: fakeAgentTerminal(),
    pid: 0,
    launchCwd: "/",
    worktreePath: "/",
    startedAt: Date.now(),
    existingAgentSessionIds: new Set(),
    initialInput: null,
    ...fields,
  };
}
