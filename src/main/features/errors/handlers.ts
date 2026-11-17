import type { CommandHandler } from "../../../shared/ipc.js";
import { clearErrorNotices, dismissErrorNotice, listErrorNotices } from "../../errors/center.js";

export const errorsHandlers: {
  [K in "errors:list" | "errors:dismiss" | "errors:clear"]: CommandHandler<K>;
} = {
  "errors:list": () => listErrorNotices(),
  "errors:dismiss": (id) => {
    dismissErrorNotice(id);
  },
  "errors:clear": () => {
    clearErrorNotices();
  },
};
