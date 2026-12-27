export type Result<T, E = null> =
  | {
      ok: true;
      data: T;
    }
  | {
      ok: false;
      error: E;
    };

export interface UnexpectedError {
  kind: "unexpected";
  message: string;
  detail?: string;
}
