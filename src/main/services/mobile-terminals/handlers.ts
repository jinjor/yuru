import type { IpcHandler } from "../../../shared/ipc.js";
import type { MobileTerminals } from "./mobile-terminals.js";

type MobileTerminalsIpcName =
  | "mobileTerminals:open"
  | "mobileTerminals:cancelPairing"
  | "mobileTerminals:takeBack";

export function createMobileTerminalsHandlers(mobileTerminals: MobileTerminals): {
  [K in MobileTerminalsIpcName]: IpcHandler<K>;
} {
  return {
    "mobileTerminals:open": (terminalRuntimeId) => mobileTerminals.startPairing(terminalRuntimeId),
    "mobileTerminals:cancelPairing": (terminalRuntimeId) =>
      mobileTerminals.cancelPairing(terminalRuntimeId),
    "mobileTerminals:takeBack": (terminalRuntimeId) =>
      mobileTerminals.takeBackTerminal(terminalRuntimeId),
  };
}
