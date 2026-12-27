import Type from "typebox";

export type AppErrorSeverity = "error" | "warning";

export interface AppErrorNotice {
  id: string;
  severity: AppErrorSeverity;
  message: string;
  detail?: string;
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
    errors: {
      params: Type.Tuple([]),
      value: Type.Unsafe<AppErrorNotice[]>({}),
    },
  },
};
