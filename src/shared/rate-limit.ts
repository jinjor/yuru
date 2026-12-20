import Type from "typebox";
import type { AgentId } from "./agents.js";
import { TerminalRuntimeId } from "./terminal-runtimes.js";

// rate limit で断られた所で止まっている session。解除されるまでの間だけ存在し、
// 端末の上部にその表示と「解除されたら続きを実行する」指定を出す。
export interface RateLimitStop {
  provider: AgentId;
  // 使い切っている枠が最後にリセットされる時刻 (epoch ms)。
  // provider がリセット時刻を返さない場合だけ null。
  resetsAt: number | null;
  continueWhenReset: boolean;
}

export const rateLimitContract = {
  invokes: {
    "rateLimit:setContinueWhenReset": {
      args: Type.Tuple([TerminalRuntimeId, Type.Boolean() /* continueWhenReset */]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    // rate limit で止まっている session。止まっていなければ null。
    "rateLimit:stop": {
      params: Type.Tuple([TerminalRuntimeId]),
      value: Type.Unsafe<RateLimitStop | null>({}),
    },
  },
};
