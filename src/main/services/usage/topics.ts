import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { PlanUsageMonitor } from "./plan-usage-monitor.js";

export function usageTopics(planUsageMonitor: PlanUsageMonitor): {
  "usage:planUsages": TopicSource<TopicTypes["usage:planUsages"]>;
} {
  return {
    "usage:planUsages": { load: () => planUsageMonitor.getPlanUsages() },
  };
}
