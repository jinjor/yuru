import type { ReactNode } from "react";
import { House, X } from "lucide-react";
import type { TerminalRuntimeId } from "../../../../shared/terminal-runtimes";
import { IconButton } from "../../../lib/IconButton";
import { ReorderGroup, ReorderIgnore, ReorderItem } from "../../../lib/Reorder";
import { Tab } from "../../../lib/Tab";
import styles from "./TerminalTabs.module.css";

export interface TerminalTab {
  terminalRuntimeId: TerminalRuntimeId;
  label: string;
  leading: ReactNode;
}

interface TerminalTabsProps {
  tabs: readonly TerminalTab[];
  selectedTerminalRuntimeId: TerminalRuntimeId | null;
  onSelectTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId | null) => void;
  onKillTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId) => void;
  onReorderTabs: (terminalRuntimeIds: TerminalRuntimeId[]) => void;
}

export function TerminalTabs({
  tabs,
  selectedTerminalRuntimeId,
  onSelectTerminalRuntime,
  onKillTerminalRuntime,
  onReorderTabs,
}: TerminalTabsProps) {
  return (
    <ReorderGroup
      itemIds={tabs.map((tab) => tab.terminalRuntimeId)}
      axis="horizontal"
      onReorder={(orderedIds) => onReorderTabs(orderedIds)}
    >
      <div className={styles.terminalTabs} role="tablist">
        <Tab
          className={`${styles.terminalTab} ${styles.terminalTabHome}`}
          compact
          label="Home"
          selected={selectedTerminalRuntimeId === null}
          onSelect={() => onSelectTerminalRuntime(null)}
        >
          <House size={14} strokeWidth={2} aria-hidden="true" />
        </Tab>
        {tabs.map(({ terminalRuntimeId, label, leading }) => (
          <ReorderItem
            key={terminalRuntimeId}
            id={terminalRuntimeId}
            draggingClassName={styles.terminalTabDragging}
          >
            <Tab
              className={styles.terminalTab}
              label={label}
              selected={selectedTerminalRuntimeId === terminalRuntimeId}
              onSelect={() => onSelectTerminalRuntime(terminalRuntimeId)}
              trailing={
                <ReorderIgnore>
                  <IconButton
                    className={styles.terminalTabClose}
                    label={`Kill runtime: ${label}`}
                    title="Kill runtime"
                    size="sm"
                    onClick={() => onKillTerminalRuntime(terminalRuntimeId)}
                  >
                    <X size={12} strokeWidth={2} aria-hidden="true" />
                  </IconButton>
                </ReorderIgnore>
              }
            >
              {leading}
              <span className={styles.terminalTabLabel}>{label}</span>
            </Tab>
          </ReorderItem>
        ))}
      </div>
    </ReorderGroup>
  );
}
