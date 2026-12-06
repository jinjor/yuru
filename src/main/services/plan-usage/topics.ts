import type { TopicTypes } from "../../../shared/ipc.js";
import type { TopicSource } from "../../infra/live.js";
import type { PlanUsage } from "./plan-usage.js";

export function planUsageTopics(planUsage: PlanUsage): {
  "planUsage:providers": TopicSource<TopicTypes["planUsage:providers"]>;
} {
  return {
    "planUsage:providers": { load: () => planUsage.getPlanUsages() },
  };
}
