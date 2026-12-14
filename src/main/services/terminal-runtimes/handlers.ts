import type { IpcHandler } from "../../../shared/ipc.js";
import type { TerminalRuntimes } from "./terminal-runtimes.js";

type TerminalRuntimesChannel =
  | "terminalRuntimes:hasWorkingAgent"
  | "terminalRuntimes:kill"
  | "terminalRuntimes:attachPty"
  | "terminalRuntimes:readyPty"
  | "terminalRuntimes:detachPty"
  | "terminalRuntimes:writePty"
  | "terminalRuntimes:resizePty";

export function terminalRuntimesHandlers(terminalRuntimes: TerminalRuntimes): {
  [K in TerminalRuntimesChannel]: IpcHandler<K>;
} {
  return {
    "terminalRuntimes:hasWorkingAgent": () => terminalRuntimes.hasWorkingAgent(),
    "terminalRuntimes:kill": (terminalRuntimeId) =>
      terminalRuntimes.killTerminalRuntime(terminalRuntimeId),
    "terminalRuntimes:attachPty": (terminalRuntimeId) =>
      terminalRuntimes.attachPty(terminalRuntimeId),
    "terminalRuntimes:readyPty": (terminalRuntimeId) =>
      terminalRuntimes.readyPty(terminalRuntimeId),
    "terminalRuntimes:detachPty": (terminalRuntimeId) =>
      terminalRuntimes.detachPty(terminalRuntimeId),
    "terminalRuntimes:writePty": (terminalRuntimeId, data) => {
      terminalRuntimes.writePty(terminalRuntimeId, data);
    },
    "terminalRuntimes:resizePty": (terminalRuntimeId, cols, rows) => {
      terminalRuntimes.resizePty(terminalRuntimeId, cols, rows);
    },
  };
}
