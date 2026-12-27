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

const ErrorId = Type.String();
const ErrorMessage = Type.String();
const ErrorDetail = Type.Union([Type.String(), Type.Null()]);

export const errorsContract = {
  invokes: {
    "errors:dismiss": {
      args: Type.Tuple([ErrorId]),
      result: Type.Unsafe<void>({}),
    },
    "errors:clear": {
      args: Type.Tuple([]),
      result: Type.Unsafe<void>({}),
    },
  },
  sends: {
    "errors:reportRenderer": {
      args: Type.Tuple([ErrorMessage, ErrorDetail]),
    },
  },
  channels: {
    // エラーログ。
    errors: {
      params: Type.Tuple([]),
      value: Type.Unsafe<AppErrorNotice[]>({}),
    },
  },
};
