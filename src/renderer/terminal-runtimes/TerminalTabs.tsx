import { Fragment, type ReactNode } from "react";
import { House, X } from "lucide-react";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { IconButton } from "../lib/IconButton";
import { ReorderGroup, ReorderIgnore, ReorderItem } from "../lib/Reorder";
import { Tab } from "../lib/Tab";
import styles from "./terminal-runtimes.module.css";

export interface TerminalTab {
  terminalRuntimeId: TerminalRuntimeId;
  label: string;
  leading?: ReactNode;
  // 並び替え対象の ID。onReorderTabs と合わせて渡すとドラッグで並び替えられる。
  reorderId?: string;
}

interface TerminalTabsProps {
  tabs: readonly TerminalTab[];
  selectedTerminalRuntimeId: TerminalRuntimeId | null;
  onSelectTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId | null) => void;
  onKillTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId) => void;
  onReorderTabs?: (tabIds: string[], movedId: string) => void;
}

// ターミナルの欄のタブ列。先頭の Home タブは常にあり、掴めず、落とす先にもならない。
export function TerminalTabs({
  tabs,
  selectedTerminalRuntimeId,
  onSelectTerminalRuntime,
  onKillTerminalRuntime,
  onReorderTabs,
}: TerminalTabsProps) {
  const reorderIds = onReorderTabs
    ? tabs.flatMap((tab) => (tab.reorderId !== undefined ? [tab.reorderId] : []))
    : [];

  return (
    <ReorderGroup
      itemIds={reorderIds}
      axis="horizontal"
      onReorder={(nextIds, movedId) => {
        onReorderTabs?.(nextIds, movedId);
      }}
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
        {tabs.map(({ terminalRuntimeId, label, leading, reorderId }) => {
          const tab = (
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
          );
          return reorderId !== undefined && onReorderTabs ? (
            <ReorderItem
              key={terminalRuntimeId}
              id={reorderId}
              draggingClassName={styles.terminalTabDragging}
            >
              {tab}
            </ReorderItem>
          ) : (
            <Fragment key={terminalRuntimeId}>{tab}</Fragment>
          );
        })}
      </div>
    </ReorderGroup>
  );
}
