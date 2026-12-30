import Type, { type Static } from "typebox";

export const MOBILE_ROWS = 1000;

const TerminalSize = Type.Object({
  cols: Type.Integer({ minimum: 20, maximum: 500 }),
  rows: Type.Integer({ minimum: 5, maximum: MOBILE_ROWS }),
});
export type TerminalSize = Static<typeof TerminalSize>;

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
