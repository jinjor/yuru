import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Layout } from "./layout.js";

export function createLayoutChannels(layout: Layout): {
  "layout:state": ChannelSource<ChannelTypes["layout:state"]>;
} {
  return {
    "layout:state": { load: () => layout.loadLayoutState() },
  };
}
