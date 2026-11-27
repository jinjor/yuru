import type { TopicSource } from "../../../shared/ipc.js";
import type { PlanUsageMonitor } from "./plan-usage-monitor.js";

export function usageTopics(planUsageMonitor: PlanUsageMonitor): {
  "usage:planUsages": TopicSource<"usage:planUsages">;
} {
  return {
    "usage:planUsages": { load: () => planUsageMonitor.getPlanUsages() },
  };
}
