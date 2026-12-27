import Type from "typebox";

type YuruUpdatePhase = "unavailable" | "idle" | "updating" | "ready";

export interface YuruUpdateState {
  phase: YuruUpdatePhase;
  reason?: string;
}

export const yuruUpdateContract = {
  invokes: {
    "yuruUpdate:start": {
      args: Type.Tuple([]),
      result: Type.Unsafe<void>({}),
    },
    "yuruUpdate:restart": {
      args: Type.Tuple([]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    "yuruUpdate:state": {
      params: Type.Tuple([]),
      value: Type.Unsafe<YuruUpdateState>({}),
    },
  },
};
