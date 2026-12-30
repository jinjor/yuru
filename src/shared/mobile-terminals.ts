import Type from "typebox";
import { TerminalRuntimeId } from "./terminal-runtimes.js";
import type { TerminalSize } from "./web/mobile-terminals.js";

export type { TerminalSize };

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
