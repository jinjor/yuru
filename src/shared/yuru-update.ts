import Type, { type TSchema } from "typebox";

// 画面からの Yuru 自身の更新。更新は Yuru の終了を挟んで前半と後半に分かれ、前半が
// 終わった `ready` で止まる。`unavailable` はこの app からは更新できないこと (開発版など)。
type YuruUpdatePhase = "unavailable" | "idle" | "updating" | "ready";

export interface YuruUpdateState {
  phase: YuruUpdatePhase;
  // unavailable のときだけ入る、更新できない理由。
  reason?: string;
}

export interface YuruUpdateInvokes {
  // 前半を走らせる。ready から呼ぶと、もう一度最新を取り直して build し直す。
  "yuruUpdate:start": { result: void };
  // 後半へ進む。Yuru が終了し、差し替えの後に新しい Yuru が立ち上がる。
  "yuruUpdate:restart": { result: void };
}

export const yuruUpdateInvokeArgs = {
  "yuruUpdate:start": Type.Tuple([]),
  "yuruUpdate:restart": Type.Tuple([]),
} satisfies { [K in keyof YuruUpdateInvokes]: TSchema };

export interface YuruUpdateTopics {
  // Yuru 自身の更新の進み具合。
  "yuruUpdate:state": { value: YuruUpdateState };
}

export const yuruUpdateTopicParams = {
  "yuruUpdate:state": Type.Tuple([]),
} satisfies { [K in keyof YuruUpdateTopics]: TSchema };
