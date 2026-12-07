import Type from "typebox";
import type { SessionProvider } from "./arg-names.js";

export const agentsContract = {
  invokes: {
    // インストールされている agent。CLI を入れたり消したりしても、Yuru を起動し直すまでは
    // 変わらない。CLI を探せなかった agent は入っていないものとして扱う。
    "agents:listInstalled": {
      args: Type.Tuple([]),
      result: Type.Unsafe<SessionProvider[]>({}),
    },
  },
};
