import type { IpcHandler } from "../../../shared/ipc.js";
import type { Layout } from "./layout.js";

export function createLayoutHandlers(layout: Layout): { "layout:save": IpcHandler<"layout:save"> } {
  return {
    "layout:save": (state) => {
      layout.saveLayoutState(state);
    },
  };
}
