import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { MobileTerminals } from "./mobile-terminals.js";

export function createMobileTerminalsChannels(mobileTerminals: MobileTerminals): {
  "mobileTerminals:state": ChannelSource<ChannelTypes["mobileTerminals:state"]>;
} {
  return {
    "mobileTerminals:state": {
      load: (terminalRuntimeId) => mobileTerminals.getMobileState(terminalRuntimeId),
    },
  };
}
