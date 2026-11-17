import type { SessionProvider } from "../../shared/sessions";

export function providerLabel(provider: SessionProvider): string {
  switch (provider) {
    case "claude":
      return "Claude";
    case "codex":
      return "Codex";
    case "kimi":
      return "Kimi";
    case "devin":
      return "Devin";
    case "antigravity":
      return "Antigravity";
  }
}
