import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { Errors } from "./errors.js";

export function createErrorsChannels(errors: Errors): {
  errors: ChannelSource<ChannelTypes["errors"]>;
} {
  return {
    errors: { load: () => errors.listErrorNotices() },
  };
}
