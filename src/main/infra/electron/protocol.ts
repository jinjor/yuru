import { protocol } from "electron";

// scheme の URL へのリクエストに、respond が返す Response で答える。
export function handleProtocol(
  scheme: string,
  respond: (request: { url: string; method: string }) => Response | Promise<Response>,
): void {
  protocol.handle(scheme, (request) => respond({ url: request.url, method: request.method }));
}
