import { useEffect, useState } from "react";
import type { PlanUsageWindow, ProviderPlanUsage } from "../../shared/plan-usage";
import { AGENT_LABELS } from "../../shared/agents";
import { formatRemaining } from "./planUsageRemaining";
import { ProviderDot } from "../sessions/SessionProviderDot";
import { useLive } from "../lib/useLive";
import styles from "./ProviderPlanUsageRows.module.css";

// リセットまでの残り時間は分単位で出すので、これくらいの間隔で見直せば足りる。
const CLOCK_INTERVAL_MS = 30_000;

// 最初の値が届くまでの空の一覧。描画のたびに別の配列にならないよう、1 つを使い回す。
const noPlanUsages: ProviderPlanUsage[] = [];

// sidebar のフッタに出す、provider ごとのプラン利用状況。worktree にも repo にも
// 紐づかないアプリ全体の情報なので、Errors 行と並べて置く。
// インストールされていない provider は一覧に現れないため、行ごと出ない。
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
        <div className={styles.providerPlanUsageRow} key={usage.provider} title={rowTitle(usage)}>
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
            // 取れなかったときは前回の数字を残さず、理由に置き換える。
            // 古い数字が残ると、取れていないことに気づけない。
            <span className={styles.providerPlanUsageUnavailable}>
              {unavailableLabel(usage.state)}
            </span>
          )}
        </div>
      ))}
    </div>
  );
}

function ProviderPlanUsageCell({ window, now }: { window: PlanUsageWindow | null; now: number }) {
  // window が null なのは「その provider にこの枠が無い」ことを表す
  // (Codex は 5 時間枠を持たない)。取得できていない場合は行ごと別表示になる。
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

function unavailableLabel(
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

function rowTitle(usage: ProviderPlanUsage): string {
  if (usage.state !== "ok") {
    return `${AGENT_LABELS[usage.provider]} · ${unavailableLabel(usage.state)}`;
  }
  const parts = [
    resetTitle("5h", usage.fiveHour),
    resetTitle("7d", usage.weekly),
    `updated ${new Date(usage.fetchedAt).toLocaleTimeString()}`,
  ];
  return parts.filter((part) => part !== null).join(" · ");
}

function resetTitle(label: string, window: PlanUsageWindow | null): string | null {
  if (!window || window.resetsAt === null) {
    return null;
  }
  return `${label} resets ${new Date(window.resetsAt).toLocaleString()}`;
}
