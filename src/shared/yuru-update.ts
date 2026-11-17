// 画面からの Yuru 自身の更新。更新は Yuru の終了を挟んで前半と後半に分かれ、前半が
// 終わった `ready` で止まる。`unavailable` はこの app からは更新できないこと (開発版など)。
export type YuruUpdatePhase = "unavailable" | "idle" | "updating" | "ready";

export interface YuruUpdateState {
  phase: YuruUpdatePhase;
  // unavailable のときだけ入る、更新できない理由。
  reason?: string;
}
