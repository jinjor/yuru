// 成功か失敗かを値で返す。失敗の中身 (E) は、受け取る側が使うものだけを決める。
export type Result<T, E = null> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: E;
    };

// IPC 基盤が想定外の失敗を包んで返すエラー。Error ログにも記録される。
export interface UnexpectedError {
  kind: "unexpected";
  message: string;
  detail?: string;
}
