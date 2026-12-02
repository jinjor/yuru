// 成功か失敗かを値で返す。失敗の中身 (E) は、受け取る側が使うものだけを決める。成否だけなら null。
export type Result<T, E = null> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: E;
    };
