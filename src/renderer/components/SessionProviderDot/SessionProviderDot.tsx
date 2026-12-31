import type { TopicSessionState } from "../../../shared/sessions";
import type { AgentActivityState } from "../../../shared/terminal-runtimes";
import { AGENT_LABELS, type AgentId } from "../../../shared/agents";
import { ProviderDot } from "../ProviderDot";

interface SessionProviderDotProps {
  provider: AgentId;
  state: TopicSessionState;
  activityState: AgentActivityState;
}

export function SessionProviderDot({ provider, state, activityState }: SessionProviderDotProps) {
  const stateLabel = state === "active" ? `${state} · ${activityState}` : state;
  const providerName = AGENT_LABELS[provider];
  const title = `${providerName} · ${stateLabel}`;

  return (
    <ProviderDot
      provider={provider}
      state={state}
      working={state === "active" && activityState === "working"}
      title={title}
      ariaLabel={`${providerName} session ${stateLabel}`}
    />
  );
}
