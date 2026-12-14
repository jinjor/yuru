import type { IpcHandler } from "../../../shared/ipc.js";
import type { ExternalUrl } from "./external-url.js";

export function externalUrlHandlers(externalUrl: ExternalUrl): {
  "externalUrl:open": IpcHandler<"externalUrl:open">;
} {
  return {
    "externalUrl:open": (url) => externalUrl.openExternalUrl(url),
  };
}
