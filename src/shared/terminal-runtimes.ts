import Type, { type Static } from "typebox";

export const TerminalRuntimeId = Type.String();
export type TerminalRuntimeId = Static<typeof TerminalRuntimeId>;

export type AgentActivityState = "working" | "waiting";

// pty に書き込むバイト列。JSON Schema にはバイト列の型が無いので、オブジェクトであることだけを確かめる。
const Bytes = Type.Unsafe<Uint8Array>({ type: "object" });
const TerminalCols = Type.Number();
const TerminalRows = Type.Number();

export const terminalRuntimesContract = {
  invokes: {
    // 更新のための再起動が止めてしまう作業があるか。動いている agent の活動状態から判定する。
    "terminalRuntimes:hasWorkingAgent": {
      args: Type.Tuple([]),
      result: Type.Unsafe<boolean>({}),
    },
    "terminalRuntimes:kill": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
    "terminalRuntimes:attachPty": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<string>({}),
    },
    "terminalRuntimes:readyPty": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
    "terminalRuntimes:detachPty": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
  },
  sends: {
    "terminalRuntimes:writePty": {
      args: Type.Tuple([TerminalRuntimeId, Bytes]),
    },
    "terminalRuntimes:resizePty": {
      args: Type.Tuple([TerminalRuntimeId, TerminalCols, TerminalRows]),
    },
  },
};

// main から renderer への通知。検査しないので型だけを書く。
export interface TerminalRuntimesEvents {
  "terminalRuntimes:exited": [terminalRuntimeId: TerminalRuntimeId];
  "terminalRuntimes:ptyData": [terminalRuntimeId: TerminalRuntimeId, data: string];
}
