import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Terminal as TerminalIcon } from "lucide-react";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { useErrorToast } from "../lib/ErrorToast";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import {
  TerminalHost,
  type ExtraTerminalLinkFinder,
  type TerminalLinkPosition,
} from "../terminal-runtimes/TerminalHost";
import { TerminalPanel } from "../terminal-runtimes/TerminalPanel";
import styles from "./topics.module.css";

interface MainTerminalPanelProps {
  repoId: string;
  onUrlActivate: (url: string) => void;
  onPathLinkActivate: (
    path: string,
    line: number | undefined,
    position: TerminalLinkPosition,
  ) => void;
  findExtraLinks: ExtraTerminalLinkFinder;
}

type TerminalSelection =
  | { kind: "initial" }
  | { kind: "home" }
  | { kind: "terminal"; terminalRuntimeId: TerminalRuntimeId };

const noTerminals: TerminalRuntimeId[] = [];

// main のターミナルの欄。repo のルートで開いた素のターミナルをタブで切り替える。
export function MainTerminalPanel({
  repoId,
  onUrlActivate,
  onPathLinkActivate,
  findExtraLinks,
}: MainTerminalPanelProps) {
  const showErrorToast = useErrorToast();
  const liveTerminals = useLive("sessions:mainTerminals", repoId).value;
  const terminals = liveTerminals ?? noTerminals;
  const [selection, setSelection] = useState<TerminalSelection>({ kind: "initial" });

  const isOpeningRef = useRef(false);
  const openMainTerminal = useCallback(async (): Promise<void> => {
    if (isOpeningRef.current) {
      return;
    }
    isOpeningRef.current = true;
    try {
      const result = await invoke("sessions:openMainTerminal", repoId);
      if (!result.ok) {
        showErrorToast(result.error.message, result.error.detail);
        return;
      }
      setSelection({ kind: "terminal", terminalRuntimeId: result.data.terminalRuntimeId });
    } finally {
      isOpeningRef.current = false;
    }
  }, [repoId, showErrorToast]);

  // 初めて開いたとき、ターミナルが無ければ 1 つ開く。全部閉じた後に自動で開き直すことは
  // せず、Home の Open Terminal から開く。
  const openedOnceRef = useRef(false);
  useEffect(() => {
    if (liveTerminals === undefined || openedOnceRef.current) {
      return;
    }
    openedOnceRef.current = true;
    if (liveTerminals.length === 0) {
      void openMainTerminal();
    }
  }, [liveTerminals, openMainTerminal]);

  const selectedTerminalRuntimeId =
    selection.kind === "initial"
      ? (liveTerminals?.[0] ?? null)
      : selection.kind === "home"
        ? null
        : selection.terminalRuntimeId;

  return (
    <TerminalPanel
      tabs={terminals.map((terminalRuntimeId) => ({
        terminalRuntimeId,
        label: "Terminal",
      }))}
      selectedTerminalRuntimeId={selectedTerminalRuntimeId}
      onSelectTerminalRuntime={(terminalRuntimeId) =>
        setSelection(
          terminalRuntimeId === null ? { kind: "home" } : { kind: "terminal", terminalRuntimeId },
        )
      }
      renderTerminal={(terminalRuntimeId) => (
        <TerminalHost
          terminalRuntimeId={terminalRuntimeId}
          onUrlActivate={onUrlActivate}
          onPathLinkActivate={onPathLinkActivate}
          findExtraLinks={findExtraLinks}
        />
      )}
      renderHome={() => (
        <MainTerminalHome
          onOpenTerminal={() => {
            void openMainTerminal();
          }}
        />
      )}
    />
  );
}

// main のホーム。repo のルートで素のターミナルを開く。
function MainTerminalHome({ onOpenTerminal }: { onOpenTerminal: () => void }) {
  const labelId = useId();
  return (
    <div className={styles.mainTerminalHome} role="region" aria-label="Home">
      <div className={styles.mainTerminalHomePanel}>
        <div className={styles.mainTerminalHomeSection} role="group" aria-labelledby={labelId}>
          <div className={styles.mainTerminalHomeLabel} id={labelId} role="heading" aria-level={3}>
            Terminal
          </div>
          <button
            type="button"
            className={styles.mainTerminalHomeAction}
            onClick={onOpenTerminal}
            title="Open a terminal at the repository root"
          >
            <TerminalIcon size={14} strokeWidth={2} aria-hidden="true" />
            <span className={styles.mainTerminalHomeActionLabel}>Open Terminal</span>
          </button>
        </div>
      </div>
    </div>
  );
}
