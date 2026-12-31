import { ArrowDownToLine, LoaderCircle, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { YuruUpdateState } from "../../../shared/yuru-update";
import { IconButton } from "../../lib/IconButton";
import { YuruUpdateRestartModal } from "./YuruUpdateRestartModal";
import { invoke } from "../../lib/ipc";
import { useLive } from "../../lib/useLive";
import styles from "./YuruUpdateRow.module.css";

const idleState: YuruUpdateState = { phase: "idle" };

export function YuruUpdateRow() {
  const state = useLive("yuruUpdate:state").value ?? idleState;
  const [isRestartConfirmOpen, setIsRestartConfirmOpen] = useState(false);
  const isReady = state.phase === "ready";
  const isDisabled = state.phase === "unavailable" || state.phase === "updating";

  const requestRestart = async (): Promise<void> => {
    const result = await invoke("terminalRuntimes:hasWorkingAgent");
    if (!result.ok) {
      return;
    }
    if (result.data) {
      setIsRestartConfirmOpen(true);
      return;
    }
    restart();
  };

  return (
    <div className={styles.yuruUpdateRow}>
      <button
        type="button"
        className={styles.yuruUpdateMain}
        disabled={isDisabled}
        onClick={() => {
          if (!isReady) {
            startUpdate();
            return;
          }
          void requestRestart();
        }}
        title={state.reason}
      >
        <YuruUpdateRowIcon phase={state.phase} />
        <span>{getRowLabel(state)}</span>
      </button>
      {isReady && (
        <IconButton label="Update again" size="sm" onClick={startUpdate}>
          <RefreshCw size={12} strokeWidth={2} />
        </IconButton>
      )}
      {isRestartConfirmOpen && (
        <YuruUpdateRestartModal
          onCancel={() => setIsRestartConfirmOpen(false)}
          onRestart={() => {
            setIsRestartConfirmOpen(false);
            restart();
          }}
        />
      )}
    </div>
  );
}

function YuruUpdateRowIcon({ phase }: { phase: YuruUpdateState["phase"] }) {
  if (phase === "updating") {
    return (
      <LoaderCircle
        className={styles.yuruUpdateRowIcon}
        size={12}
        strokeWidth={2}
        aria-hidden="true"
      />
    );
  }
  return <ArrowDownToLine size={12} strokeWidth={2} aria-hidden="true" />;
}

function getRowLabel(state: YuruUpdateState): string {
  switch (state.phase) {
    case "updating":
      return "Updating…";
    case "ready":
      return "Restart to update";
    default:
      return "Update Yuru";
  }
}

function startUpdate(): void {
  void invoke("yuruUpdate:start");
}

function restart(): void {
  void invoke("yuruUpdate:restart");
}
