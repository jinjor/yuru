import Type, { type TSchema } from "typebox";

// error = ユーザー操作の失敗やルール外の例外。warning = バックグラウンド処理の失敗。
export type AppErrorSeverity = "error" | "warning";

export interface AppErrorNotice {
  id: string;
  severity: AppErrorSeverity;
  message: string;
  detail?: string;
  // 同一内容が連続した回数 (DevTools と同様に 1 行へまとめる)。timestamp は最終発生時刻。
  count: number;
  timestamp: number;
}

export interface ErrorsInvokes {
  "errors:dismiss": { result: void };
  "errors:clear": { result: void };
}

export const errorsInvokeArgs = {
  "errors:dismiss": Type.Tuple([Type.String() /* id */]),
  "errors:clear": Type.Tuple([]),
} satisfies { [K in keyof ErrorsInvokes]: TSchema };

export const errorsSendArgs = {
  "errors:reportRenderer": Type.Tuple(
    [Type.String() /* message */, Type.Optional(Type.Union([Type.String(), Type.Undefined()]))],
    { minItems: 1 },
  ),
};

export interface ErrorsTopics {
  // エラーログ。
  errors: { value: AppErrorNotice[] };
}

export const errorsTopicParams = {
  errors: Type.Tuple([]),
} satisfies { [K in keyof ErrorsTopics]: TSchema };
