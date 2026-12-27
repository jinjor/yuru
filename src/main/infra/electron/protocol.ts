import { protocol } from "electron";

export function handleProtocol(
  scheme: string,
  respond: (request: { url: string; method: string }) => Response | Promise<Response>,
): void {
  protocol.handle(scheme, (request) => respond({ url: request.url, method: request.method }));
}
