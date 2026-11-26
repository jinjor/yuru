import type { IpcHandler } from "../../../shared/ipc.js";
import { openExternalUrl } from "./external-url.js";

export function externalUrlHandlers(): {
  "externalUrl:open": IpcHandler<"externalUrl:open">;
} {
  return {
    "externalUrl:open": (url) => openExternalUrl(url),
  };
}
