import type { IpcHandler } from "../../../shared/ipc.js";
import type { Errors } from "./errors.js";

export function createErrorsHandlers(errors: Errors): {
  [K in "errors:dismiss" | "errors:clear" | "errors:reportRenderer"]: IpcHandler<K>;
} {
  return {
    "errors:dismiss": (id) => {
      errors.dismissErrorNotice(id);
    },
    "errors:clear": () => {
      errors.clearErrorNotices();
    },
    "errors:reportRenderer": (message, detail) => {
      errors.recordRendererError(message, detail);
    },
  };
}
