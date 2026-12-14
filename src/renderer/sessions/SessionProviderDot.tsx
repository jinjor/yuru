import { type WorktreeSessionState } from "../../shared/sessions";
import type { AgentActivityState } from "../../shared/terminal-runtimes";
import { AGENT_LABELS, type AgentId } from "../../shared/agents";
import styles from "./SessionProviderDot.module.css";

interface SessionProviderDotProps {
  kind: "primary" | "suggested";
  provider: AgentId;
  state: WorktreeSessionState;
  activityState: AgentActivityState;
}

// provider ごとの色。
const PROVIDER_CLASSES: Record<AgentId, string> = {
  claude: styles.providerClaude,
  codex: styles.providerCodex,
  devin: styles.providerDevin,
  antigravity: styles.providerAntigravity,
};

const STATE_CLASSES: Record<WorktreeSessionState, string> = {
  active: styles.active,
  inactive: styles.inactive,
};

export function ProviderDot({ provider }: { provider: AgentId }) {
  return (
    <span className={`${styles.providerDot} ${PROVIDER_CLASSES[provider]}`} aria-hidden="true" />
  );
}

export function SessionProviderDot({
  kind,
  provider,
  state,
  activityState,
}: SessionProviderDotProps) {
  const stateLabel = state === "active" ? `${state} · ${activityState}` : state;
  const providerName = AGENT_LABELS[provider];
  const kindLabel = kind === "suggested" ? "suggested session" : "primary session";
  const title =
    kind === "suggested"
      ? `${providerName} · suggested · ${stateLabel}`
      : `${providerName} · ${stateLabel}`;

  return (
    <span
      className={[
        styles.providerDot,
        styles.sessionProviderDot,
        PROVIDER_CLASSES[provider],
        kind === "suggested" ? styles.suggested : "",
        STATE_CLASSES[state],
        state === "active" && activityState === "working" ? styles.activityWorking : "",
      ]
        .filter(Boolean)
        .join(" ")}
      title={title}
      aria-label={`${providerName} ${kindLabel} ${stateLabel}`}
    />
  );
}
