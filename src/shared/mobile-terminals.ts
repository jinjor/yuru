import Type, { type Static } from "typebox";
import { TerminalRuntimeId } from "./terminal-runtimes.js";

const TerminalSize = Type.Object({
  cols: Type.Integer({ minimum: 20, maximum: 500 }),
  rows: Type.Integer({ minimum: 5, maximum: 300 }),
});
export type TerminalSize = Static<typeof TerminalSize>;

export type MobileTerminalState =
  | { kind: "pairing"; url: string }
  | { kind: "controlled"; size: TerminalSize };

export const mobileTerminalsContract = {
  invokes: {
    "mobileTerminals:open": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
      error: Type.Unsafe<{ kind: "not-running" } | { kind: "no-network" }>({}),
    },
    "mobileTerminals:cancelPairing": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
    "mobileTerminals:takeBack": {
      args: Type.Tuple([TerminalRuntimeId]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    "mobileTerminals:state": {
      params: Type.Tuple([TerminalRuntimeId]),
      value: Type.Unsafe<MobileTerminalState | null>({}),
    },
  },
};

export const MobilePairRequest = Type.Object({
  pairingKey: Type.String(),
  size: TerminalSize,
});
export type MobilePairRequest = Static<typeof MobilePairRequest>;

export interface MobilePairResponse {
  connectionId: string;
}

export const MobileOutputRequest = TerminalSize;

const MobileInput = Type.Union([
  Type.Object({
    kind: Type.Literal("text"),
    text: Type.String({ pattern: "^[^\\u0000-\\u0008\\u000b-\\u001f\\u007f-\\u009f]*$" }),
  }),
  Type.Object({ kind: Type.Literal("escape") }),
  Type.Object({
    kind: Type.Literal("scroll"),
    data: Type.String({ pattern: "^(\\u001b\\[<6[45];\\d+;\\d+M|\\u001b[O\\[][AB])+$" }),
  }),
]);
export type MobileInput = Static<typeof MobileInput>;

export const MobileInputRequest = Type.Object({
  sentAt: Type.Number(),
  input: MobileInput,
});
export type MobileInputRequest = Static<typeof MobileInputRequest>;

export type MobileOutputMessage =
  | { kind: "screen"; data: string; now: number }
  | { kind: "output"; data: string }
  | { kind: "ping"; now: number }
  | { kind: "ended" }
  | { kind: "replaced" };
