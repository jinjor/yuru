import { type WorktreeSessionState, type AgentActivityState } from "../../shared/sessions";
import { AGENT_LABELS, type AgentId } from "../../shared/agents";
import "./SessionProviderDot.css";

interface SessionProviderDotProps {
  kind: "primary" | "suggested";
  provider: AgentId;
  state: WorktreeSessionState;
  activityState: AgentActivityState;
}

export function ProviderDot({ provider }: { provider: AgentId }) {
  return <span className={`session-provider-dot provider-${provider}`} aria-hidden="true" />;
}

export function SessionProviderDot({
  kind,
  provider,
  state,
  activityState,
}: SessionProviderDotProps) {
  const activityClass = state === "active" ? `activity-${activityState}` : "";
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
        "session-provider-dot",
        `provider-${provider}`,
        kind === "suggested" ? "suggested" : "",
        state,
        activityClass,
      ]
        .filter(Boolean)
        .join(" ")}
      title={title}
      aria-label={`${providerName} ${kindLabel} ${stateLabel}`}
    />
  );
}
