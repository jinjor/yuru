import Type from "typebox";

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

export const errorsContract = {
  invokes: {
    "errors:dismiss": {
      args: Type.Tuple([Type.String() /* id */]),
      result: Type.Unsafe<void>({}),
    },
    "errors:clear": {
      args: Type.Tuple([]),
      result: Type.Unsafe<void>({}),
    },
  },
  sends: {
    "errors:reportRenderer": {
      args: Type.Tuple(
        [Type.String() /* message */, Type.Optional(Type.Union([Type.String(), Type.Undefined()]))],
        { minItems: 1 },
      ),
    },
  },
  topics: {
    // エラーログ。
    errors: {
      params: Type.Tuple([]),
      value: Type.Unsafe<AppErrorNotice[]>({}),
    },
  },
};
