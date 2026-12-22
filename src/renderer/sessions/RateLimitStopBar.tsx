import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { AGENT_LABELS } from "../../shared/agents";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import styles from "./sessions.module.css";

interface RateLimitStopBarProps {
  terminalRuntimeId: TerminalRuntimeId;
}

// 使い切っている枠がリセットされる時刻。今日中なら時刻だけ、日をまたぐなら日付も出す。
function formatResetsAt(resetsAt: number): string {
  const reset = new Date(resetsAt);
  const time = reset.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return reset.toDateString() === new Date().toDateString()
    ? time
    : `${reset.toLocaleDateString("en", { month: "short", day: "numeric" })} ${time}`;
}

// rate limit で断られた所で止まっている session に出す。止まっている間だけ存在し、
// 解除されると消える。閉じる操作は無い。
export function RateLimitStopBar({ terminalRuntimeId }: RateLimitStopBarProps) {
  const stop = useLive("rateLimit:stop", terminalRuntimeId).value ?? null;
  if (!stop) {
    return null;
  }
  return (
    <div className={styles.rateLimitStopBar}>
      <span className={styles.rateLimitStopBarState}>
        {AGENT_LABELS[stop.provider]} limit reached
        {stop.resetsAt !== null && ` · resets ${formatResetsAt(stop.resetsAt)}`}
      </span>
      {stop.resetsAt === null ? (
        <span className={styles.rateLimitStopBarContinue}>Reset time unavailable</span>
      ) : (
        <label className={styles.rateLimitStopBarContinue}>
          <input
            type="checkbox"
            checked={stop.continueWhenReset}
            onChange={(event) => {
              void invoke(
                "rateLimit:setContinueWhenReset",
                terminalRuntimeId,
                event.target.checked,
              );
            }}
          />
          Continue when the limit resets
        </label>
      )}
    </div>
  );
}
