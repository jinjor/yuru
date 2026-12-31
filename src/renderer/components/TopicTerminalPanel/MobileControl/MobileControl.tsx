import { Fragment, useCallback, type ReactNode } from "react";
import type { TerminalSize } from "../../../../shared/mobile-terminals";
import type { TerminalRuntimeId } from "../../../../shared/terminal-runtimes";
import { Button } from "../../../lib/Button";
import { invoke } from "../../../lib/ipc";
import { useLive } from "../../../lib/useLive";
import { PairingModal } from "./PairingModal";
import styles from "./mobile-terminals.module.css";

interface MobileControlProps {
  terminalRuntimeId: TerminalRuntimeId;
  renderTerminal: (remoteSize: TerminalSize | null) => ReactNode;
}

export function MobileControl({ terminalRuntimeId, renderTerminal }: MobileControlProps) {
  const state = useLive("mobileTerminals:state", terminalRuntimeId).value ?? null;
  const remoteSize = state?.kind === "controlled" ? state.size : null;
  const cancelPairing = useCallback(() => {
    void invoke("mobileTerminals:cancelPairing", terminalRuntimeId);
  }, [terminalRuntimeId]);

  return (
    <>
      {remoteSize && (
        <div className={styles.mobileControlBar} role="status">
          <span>Controlled from mobile</span>
          <Button onClick={() => void invoke("mobileTerminals:takeBack", terminalRuntimeId)}>
            Take back
          </Button>
        </div>
      )}
      <Fragment key={remoteSize ? `${remoteSize.cols}x${remoteSize.rows}` : "local"}>
        {renderTerminal(remoteSize)}
      </Fragment>
      {state?.kind === "pairing" && <PairingModal url={state.url} onClose={cancelPairing} />}
    </>
  );
}
