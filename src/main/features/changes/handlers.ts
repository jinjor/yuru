import type { CommandHandler } from "../../../shared/ipc.js";
import { getHeadSha, getPathStates } from "./changes.js";

export const changesHandlers: {
  [K in "git:pathStates" | "git:headSha"]: CommandHandler<K>;
} = {
  "git:pathStates": getPathStates,
  "git:headSha": getHeadSha,
};
