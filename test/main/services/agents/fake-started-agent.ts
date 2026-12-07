import type { AgentTerminal, StartedAgent } from "../../../../src/main/services/agents/agent.ts";

// 本物の端末の代わり。テストは exited を書き換えて終了させる。
export type FakeAgentTerminal = AgentTerminal & { exited: boolean };

export function fakeAgentTerminal(): FakeAgentTerminal {
  const fake: FakeAgentTerminal = {
    exited: false,
    hasExited: () => fake.exited,
  };
  return fake;
}

// 端末で起動した agent の CLI。
export function fakeStartedAgent(fields: Partial<StartedAgent> = {}): StartedAgent {
  return {
    terminal: fakeAgentTerminal(),
    pid: 0,
    startedAt: Date.now(),
    ...fields,
  };
}
