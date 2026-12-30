import { useEffect, useState } from "react";
import type { PlanUsageWindow, ProviderPlanUsage } from "../../shared/plan-usage";
import { AGENT_LABELS } from "../../shared/agents";
import { formatRemaining } from "./planUsageRemaining";
import { ProviderDot } from "../sessions/SessionProviderDot";
import { useLive } from "../lib/useLive";
import styles from "./ProviderPlanUsageRows.module.css";

const CLOCK_INTERVAL_MS = 30_000;

const noPlanUsages: ProviderPlanUsage[] = [];

export function ProviderPlanUsageRows() {
  const usages = useLive("planUsage:providers").value ?? noPlanUsages;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, CLOCK_INTERVAL_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);
  if (usages.length === 0) {
    return null;
  }
  return (
    <div className={styles.providerPlanUsageRows}>
      <div className={styles.providerPlanUsageHeading}>
        <span className={styles.providerPlanUsageProvider} />
        <span className={styles.providerPlanUsageCellLabel}>5h</span>
        <span className={styles.providerPlanUsageCellLabel}>7d</span>
      </div>
      {usages.map((usage) => (
        <div
          className={styles.providerPlanUsageRow}
          key={usage.provider}
          title={getRowTitle(usage)}
        >
          <span className={styles.providerPlanUsageProvider}>
            <ProviderDot provider={usage.provider} />
            {AGENT_LABELS[usage.provider]}
          </span>
          {usage.state === "ok" ? (
            <>
              <ProviderPlanUsageCell window={usage.fiveHour} now={now} />
              <ProviderPlanUsageCell window={usage.weekly} now={now} />
            </>
          ) : (
            <span className={styles.providerPlanUsageUnavailable}>
              {getUnavailableLabel(usage.state)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function ProviderPlanUsageCell({ window, now }: { window: PlanUsageWindow | null; now: number }) {
  if (!window) {
    return (
      <span className={styles.providerPlanUsageCell}>
        <span className={styles.providerPlanUsagePercent}>—</span>
        <span className={styles.providerPlanUsageRemaining}>—</span>
      </span>
    );
  }
  const percent = Math.round(window.usedPercent);
  return (
    <span className={styles.providerPlanUsageCell}>
      <span
        className={`${styles.providerPlanUsagePercent}${percent >= 80 ? ` ${styles.high}` : ""}`}
      >
        {percent}%
      </span>
      <span className={styles.providerPlanUsageRemaining}>
        {window.resetsAt === null ? "—" : formatRemaining(window.resetsAt - now)}
      </span>
    </span>
  );
}

function getUnavailableLabel(
  state: "logged-out" | "no-plan-limits" | "unavailable" | "failed",
): string {
  switch (state) {
    case "logged-out":
      return "not logged in";
    case "no-plan-limits":
      return "no plan limits";
    case "unavailable":
      return "unavailable";
    case "failed":
      return "unavailable";
  }
}

function getRowTitle(usage: ProviderPlanUsage): string {
  if (usage.state !== "ok") {
    return `${AGENT_LABELS[usage.provider]} · ${getUnavailableLabel(usage.state)}`;
  }
  const parts = [
    formatResetTitle("5h", usage.fiveHour),
    formatResetTitle("7d", usage.weekly),
    `updated ${new Date(usage.fetchedAt).toLocaleTimeString()}`,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}

function formatResetTitle(label: string, window: PlanUsageWindow | null): string | null {
  if (!window || window.resetsAt === null) {
    return null;
  }
  return `${label} resets ${new Date(window.resetsAt).toLocaleString()}`;
}
