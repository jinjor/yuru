import Type, { type Static } from "typebox";
import type { Result } from "../../shared/result.js";

export const ApiRequestSchema = Type.Object({
  command: Type.String(),
  args: Type.Record(Type.String(), Type.Unknown()),
});
export type ApiRequest = Static<typeof ApiRequestSchema>;

export type ApiRequestHandler = (
  request: ApiRequest,
) => Result<unknown, { message: string }> | Promise<Result<unknown, { message: string }>>;

// CLI は失敗のメッセージを表示するだけなので、メッセージだけを返す。
export function failApiRequest(message: string): Result<never, { message: string }> {
  return {
    ok: false,
    error: { message },
  };
}
