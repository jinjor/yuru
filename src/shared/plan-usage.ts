import Type from "typebox";
import type { AgentId } from "./agents.js";

export interface PlanUsageWindow {
  usedPercent: number;
  resetsAt: number | null;
}

export type ProviderPlanUsage = { provider: AgentId } & (
  | {
      state: "ok";
      fiveHour: PlanUsageWindow | null;
      weekly: PlanUsageWindow | null;
      fetchedAt: number;
    }
  | { state: "logged-out" }
  | { state: "no-plan-limits" }
  | { state: "unavailable" }
  | { state: "failed" }
);

export const planUsageContract = {
  channels: {
    "planUsage:providers": {
      params: Type.Tuple([]),
      value: Type.Unsafe<ProviderPlanUsage[]>({}),
    },
  },
};
