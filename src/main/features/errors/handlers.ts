import type { CommandHandler } from "../../../shared/ipc.js";
import { clearErrorNotices, dismissErrorNotice } from "../../errors/center.js";

export const errorsHandlers: {
  [K in "errors:dismiss" | "errors:clear"]: CommandHandler<K>;
} = {
  "errors:dismiss": (id) => {
    dismissErrorNotice(id);
  },
  "errors:clear": () => {
    clearErrorNotices();
  },
};
