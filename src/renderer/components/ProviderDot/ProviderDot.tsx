import type { AgentId } from "../../../shared/agents";
import styles from "./ProviderDot.module.css";

interface ProviderDotProps {
  provider: AgentId;
  state?: "active" | "inactive";
  working?: boolean;
  title?: string;
  ariaLabel?: string;
}

const PROVIDER_CLASSES: Record<AgentId, string> = {
  claude: styles.providerClaude,
  codex: styles.providerCodex,
  devin: styles.providerDevin,
  antigravity: styles.providerAntigravity,
};

const STATE_CLASSES: Record<"active" | "inactive", string> = {
  active: styles.active,
  inactive: styles.inactive,
};

export function ProviderDot({ provider, state, working, title, ariaLabel }: ProviderDotProps) {
  return (
    <span
      className={[
        styles.providerDot,
        PROVIDER_CLASSES[provider],
        state ? STATE_CLASSES[state] : "",
        working ? styles.working : "",
      ]
        .filter(Boolean)
        .join(" ")}
      title={title}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
    />
  );
}
