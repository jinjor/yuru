import Type from "typebox";

// 画面からの Yuru 自身の更新。更新は Yuru の終了を挟んで前半と後半に分かれ、前半が
// 終わった `ready` で止まる。`unavailable` はこの app からは更新できないこと (開発版など)。
type YuruUpdatePhase = "unavailable" | "idle" | "updating" | "ready";

export interface YuruUpdateState {
  phase: YuruUpdatePhase;
  // unavailable のときだけ入る、更新できない理由。
  reason?: string;
}

export const yuruUpdateContract = {
  invokes: {
    // 前半を走らせる。ready から呼ぶと、もう一度最新を取り直して build し直す。
    "yuruUpdate:start": {
      args: Type.Tuple([]),
      result: Type.Unsafe<void>({}),
    },
    // 後半へ進む。Yuru が終了し、差し替えの後に新しい Yuru が立ち上がる。
    "yuruUpdate:restart": {
      args: Type.Tuple([]),
      result: Type.Unsafe<void>({}),
    },
  },
  channels: {
    // Yuru 自身の更新の進み具合。
    "yuruUpdate:state": {
      params: Type.Tuple([]),
      value: Type.Unsafe<YuruUpdateState>({}),
    },
  },
};
