import type { InvokeHandler } from "../../../shared/ipc.js";
import { openExternalUrl } from "./external-url.js";

export function externalUrlHandlers(): {
  "externalUrl:open": InvokeHandler<"externalUrl:open">;
} {
  return {
    "externalUrl:open": (url) => openExternalUrl(url),
  };
}
