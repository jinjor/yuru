import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { YuruUpdate } from "./yuru-update.js";

export function createYuruUpdateChannels(yuruUpdate: YuruUpdate): {
  "yuruUpdate:state": ChannelSource<ChannelTypes["yuruUpdate:state"]>;
} {
  return {
    "yuruUpdate:state": { load: () => yuruUpdate.getState() },
  };
}
