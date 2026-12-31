import { Smartphone } from "lucide-react";
import type { TerminalRuntimeId } from "../../../../shared/terminal-runtimes";
import { useErrorToast } from "../../../lib/ErrorToast";
import { IconButton } from "../../../lib/IconButton";
import { invoke } from "../../../lib/ipc";
import { useLive } from "../../../lib/useLive";

interface OpenOnMobileButtonProps {
  terminalRuntimeId: TerminalRuntimeId;
}

export function OpenOnMobileButton({ terminalRuntimeId }: OpenOnMobileButtonProps) {
  const showErrorToast = useErrorToast();
  const state = useLive("mobileTerminals:state", terminalRuntimeId).value ?? null;

  const openOnMobile = async (): Promise<void> => {
    const result = await invoke("mobileTerminals:open", terminalRuntimeId);
    if (result.ok) {
      return;
    }
    switch (result.error.kind) {
      case "no-network":
        showErrorToast("Connect this Mac to a network to open the terminal on mobile.");
        return;
      case "not-running":
        showErrorToast("This session is no longer running.");
        return;
      case "unexpected":
        showErrorToast(result.error.message, result.error.detail);
    }
  };

  return (
    <IconButton
      label="Open on mobile"
      disabled={state !== null}
      onClick={() => void openOnMobile()}
    >
      <Smartphone size={14} strokeWidth={2} aria-hidden="true" />
    </IconButton>
  );
}
