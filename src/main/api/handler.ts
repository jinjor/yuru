import Type, { type Static, type TSchema } from "typebox";
import { Compile, type Validator } from "typebox/compile";
import type { Result } from "../../shared/result.js";
import { AgentId } from "../../shared/agents.js";
import { GitDiffScope } from "../../shared/changes.js";
import { invalidArguments } from "../infra/arguments.js";
import { failApiRequest, type ApiRequestHandler } from "./protocol.js";

const NonEmptyString = Type.String({ minLength: 1 });
const NonBlankString = Type.String({ pattern: "\\S" });
const AbsolutePath = Type.String({ pattern: "^/" });

const sessionCreateCommon = {
  provider: AgentId,
  prompt: Type.Optional(Type.String()),
  model: Type.Optional(NonEmptyString),
};

// yuru CLI が呼べるコマンドの契約。args は届いた値を検査するスキーマ、result は戻り値の型を
// 運ぶだけのスキーマ (Type.Unsafe) で検査には使わない。
const apiCommands = {
  ping: {
    args: Type.Object({}),
    result: Type.Unsafe<"pong">({}),
  },
  "session.create": {
    args: Type.Union([
      Type.Object({
        ...sessionCreateCommon,
        topicId: NonEmptyString,
        topicName: Type.Optional(Type.Never()),
        repoPath: Type.Optional(AbsolutePath),
        worktreePath: Type.Optional(AbsolutePath),
      }),
      Type.Object({
        ...sessionCreateCommon,
        topicId: Type.Optional(Type.Never()),
        topicName: Type.Optional(NonBlankString),
        repoPath: AbsolutePath,
        worktreePath: Type.Optional(AbsolutePath),
      }),
      Type.Object({
        ...sessionCreateCommon,
        topicId: Type.Optional(Type.Never()),
        topicName: Type.Optional(NonBlankString),
        repoPath: Type.Optional(AbsolutePath),
        worktreePath: AbsolutePath,
      }),
    ]),
    result: Type.Unsafe<{ topicId: string; provider: AgentId }>({}),
  },
  "review.mark": {
    args: Type.Object({
      worktreePath: AbsolutePath,
      paths: Type.Array(NonEmptyString, { minItems: 1 }),
      scope: Type.Optional(GitDiffScope),
    }),
    result: Type.Unsafe<{ paths: string[] }>({}),
  },
  "review.unmark": {
    args: Type.Object({
      worktreePath: AbsolutePath,
      paths: Type.Array(NonEmptyString, { minItems: 1 }),
    }),
    result: Type.Unsafe<{ paths: string[] }>({}),
  },
} satisfies Record<string, { args: TSchema; result: TSchema }>;

type ApiCommand = keyof typeof apiCommands;
type ApiArgs<K extends ApiCommand> = Static<(typeof apiCommands)[K]["args"]>;
type ApiResult<K extends ApiCommand> = Static<(typeof apiCommands)[K]["result"]>;
type ApiCommandHandler<K extends ApiCommand> = (
  args: ApiArgs<K>,
) => Result<ApiResult<K>, { message: string }> | Promise<Result<ApiResult<K>, { message: string }>>;
type AllApiHandlers = { [K in ApiCommand]: ApiCommandHandler<K> };
type ApiHandlers = Omit<AllApiHandlers, "ping">;

const builtInHandlers: Pick<AllApiHandlers, "ping"> = {
  ping: () => ({ ok: true, data: "pong" }),
};

const apiValidators = new Map<string, Validator>(
  Object.entries(apiCommands).map(([command, { args }]) => [command, Compile(args)]),
);

export function createApiRequestHandler(handlers: ApiHandlers): ApiRequestHandler {
  const allHandlers: AllApiHandlers = { ...builtInHandlers, ...handlers };
  const byCommand = new Map(Object.entries(allHandlers));
  return (request) => {
    const validator = apiValidators.get(request.command);
    const handler = byCommand.get(request.command);
    if (!validator || !handler) {
      return failApiRequest(`Unknown command: ${request.command}`);
    }
    if (!validator.Check(request.args)) {
      return failApiRequest(invalidArguments(request.command, validator, request.args).message);
    }
    return handler(request.args as never);
  };
}
