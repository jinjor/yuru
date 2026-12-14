import { ArrowDownToLine, LoaderCircle, RefreshCw } from "lucide-react";
import { useState } from "react";
import type { YuruUpdateState } from "../../shared/yuru-update";
import { IconButton } from "../lib/IconButton";
import { YuruUpdateRestartModal } from "./YuruUpdateRestartModal";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import styles from "./yuru-update.module.css";

const idleState: YuruUpdateState = { phase: "idle" };

// サイドバー下部の常設導線。Yuru 自身の更新はこの 1 行で完結する。
// 押すと更新の前半 (checkout の更新と build) が走り、終わると `Restart to update` に
// 変わって待つ。いつ再起動するかはユーザーが決める。
export function YuruUpdateRow() {
  const state = useLive("yuruUpdate:state").value ?? idleState;
  const [isRestartConfirmOpen, setIsRestartConfirmOpen] = useState(false);
  const isReady = state.phase === "ready";
  const isDisabled = state.phase === "unavailable" || state.phase === "updating";

  // 動いている session を止めてしまう時だけ確認を挟む。何が動いているかは
  // 左ペインのドットに出ているので、確認には並べない。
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
        <span>{rowLabel(state)}</span>
      </button>
      {isReady && (
        // 放置している間に repository が進むことがあるので、もう一度取り直せるようにする。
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

function rowLabel(state: YuruUpdateState): string {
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
