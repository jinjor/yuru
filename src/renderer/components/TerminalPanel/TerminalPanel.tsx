import { Fragment, type ReactNode, useCallback, useEffect, useRef } from "react";
import type { TerminalRuntimeId } from "../../../shared/terminal-runtimes";
import { invoke, subscribe } from "../../lib/ipc";
import { PanelHeader } from "../../lib/PanelHeader";
import { type TerminalTab, TerminalTabs } from "./TerminalTabs";
import styles from "./TerminalPanel.module.css";

export type { TerminalTab };

interface TerminalPanelProps {
  tabs: readonly TerminalTab[];
  selectedTerminalRuntimeId: TerminalRuntimeId | null;
  onSelectTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId | null) => void;
  onReorderTabs: (terminalRuntimeIds: TerminalRuntimeId[]) => void;
  renderActions: (terminalRuntimeId: TerminalRuntimeId) => ReactNode;
  renderTerminal: (terminalRuntimeId: TerminalRuntimeId) => ReactNode;
  renderHome: () => ReactNode;
}

export function TerminalPanel({
  tabs,
  selectedTerminalRuntimeId,
  onSelectTerminalRuntime,
  onReorderTabs,
  renderActions,
  renderTerminal,
  renderHome,
}: TerminalPanelProps) {
  const displayedTerminalRuntimeId =
    selectedTerminalRuntimeId &&
    tabs.some((tab) => tab.terminalRuntimeId === selectedTerminalRuntimeId)
      ? selectedTerminalRuntimeId
      : null;

  const killingTerminalRuntimeIdsRef = useRef(new Set<TerminalRuntimeId>());
  const killTerminalRuntime = useCallback(async (terminalRuntimeId: TerminalRuntimeId) => {
    if (killingTerminalRuntimeIdsRef.current.has(terminalRuntimeId)) {
      return;
    }
    killingTerminalRuntimeIdsRef.current.add(terminalRuntimeId);
    try {
      await invoke("terminalRuntimes:kill", terminalRuntimeId);
    } finally {
      killingTerminalRuntimeIdsRef.current.delete(terminalRuntimeId);
    }
  }, []);

  useEffect(() => {
    if (displayedTerminalRuntimeId === null) {
      return;
    }
    return subscribe("terminalRuntimes:exited", (exitedTerminalRuntimeId) => {
      if (displayedTerminalRuntimeId === exitedTerminalRuntimeId) {
        onSelectTerminalRuntime(null);
      }
    });
  }, [displayedTerminalRuntimeId, onSelectTerminalRuntime]);

  return (
    <section className={styles.terminalPanel} aria-label="Terminal panel">
      <PanelHeader className={styles.terminalBar}>
        <TerminalTabs
          tabs={tabs}
          selectedTerminalRuntimeId={displayedTerminalRuntimeId}
          onSelectTerminalRuntime={onSelectTerminalRuntime}
          onKillTerminalRuntime={(terminalRuntimeId) => {
            void killTerminalRuntime(terminalRuntimeId);
          }}
          onReorderTabs={onReorderTabs}
        />
        {displayedTerminalRuntimeId && renderActions(displayedTerminalRuntimeId)}
      </PanelHeader>
      {displayedTerminalRuntimeId ? (
        <Fragment key={displayedTerminalRuntimeId}>
          {renderTerminal(displayedTerminalRuntimeId)}
        </Fragment>
      ) : (
        renderHome()
      )}
    </section>
  );
}
