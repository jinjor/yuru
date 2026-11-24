import type { CommandHandler } from "../../../shared/ipc.js";
import type { Errors } from "./errors.js";

export function errorsHandlers(errors: Errors): {
  [K in "errors:dismiss" | "errors:clear"]: CommandHandler<K>;
} {
  return {
    "errors:dismiss": (id) => {
      errors.dismissErrorNotice(id);
    },
    "errors:clear": () => {
      errors.clearErrorNotices();
    },
  };
}
