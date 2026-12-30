import type { IpcHandler } from "../../../shared/ipc.js";
import type { Agents } from "./agents.js";

export function createAgentsHandlers(agents: Agents): {
  "agents:listInstalled": IpcHandler<"agents:listInstalled">;
} {
  return {
    "agents:listInstalled": async () => (await agents.listInstalled()).map(({ agent }) => agent.id),
  };
}
