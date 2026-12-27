import Type from "typebox";
import type { AgentId } from "./agents.js";
import { TerminalRuntimeId } from "./terminal-runtimes.js";

export interface RateLimitStop {
  provider: AgentId;
  resetsAt: number | null;
  continueWhenReset: boolean;
}

const ContinueWhenReset = Type.Boolean();

export const rateLimitContract = {
  invokes: {
    "rateLimit:setContinueWhenReset": {
      args: Type.Tuple([TerminalRuntimeId, ContinueWhenReset]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    "rateLimit:stop": {
      params: Type.Tuple([TerminalRuntimeId]),
      value: Type.Unsafe<RateLimitStop | null>({}),
    },
  },
};
