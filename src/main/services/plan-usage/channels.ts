import type { ChannelTypes } from "../../../shared/ipc.js";
import type { ChannelSource } from "../../infra/live.js";
import type { PlanUsage } from "./plan-usage.js";

const PLAN_USAGE_POLL_INTERVAL_MS = 60_000;

export function createPlanUsageChannels(
  planUsage: PlanUsage,
  options: { saveEnergy: boolean },
): {
  "planUsage:providers": ChannelSource<ChannelTypes["planUsage:providers"]>;
} {
  return {
    "planUsage:providers": {
      load: () => planUsage.loadPlanUsages(),
      poll: { intervalMs: PLAN_USAGE_POLL_INTERVAL_MS, whileFocused: options.saveEnergy },
    },
  };
}
