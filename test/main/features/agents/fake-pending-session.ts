import type { PendingSession } from "../../../../src/main/features/agents/agent.ts";
import { submitTerminalInput } from "../../../../src/main/infra/terminal/terminal-input.ts";

// 本物の端末の代わり。入力の送信は本物と同じく submitTerminalInput で書き込み、書き込みは
// write で見る。テストは exited を書き換えて終了させる。
export type FakeAgentTerminal = PendingSession["terminal"] & {
  exited: boolean;
  write(data: string): void;
};

export function fakeAgentTerminal(
  fields: Partial<Pick<FakeAgentTerminal, "exited" | "write" | "serializeScreen">> = {},
): FakeAgentTerminal {
  const fake: FakeAgentTerminal = {
    exited: false,
    write() {},
    serializeScreen: async () => "",
    ...fields,
    hasExited: () => fake.exited,
    submitInput: (input, options) =>
      submitTerminalInput(
        {
          write: (data) => {
            if (!fake.exited) {
              fake.write(data);
            }
          },
        },
        input,
        options,
      ),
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
