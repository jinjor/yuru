import { Fragment } from "react";
import { House, X } from "lucide-react";
import type { TopicSessionItem } from "../../shared/sessions";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { SessionProviderDot } from "./SessionProviderDot";
import { IconButton } from "../lib/IconButton";
import { ReorderGroup, ReorderIgnore, ReorderItem } from "../lib/Reorder";
import { Tab } from "../lib/Tab";
import styles from "./sessions.module.css";

export interface TerminalTab {
  terminalRuntimeId: TerminalRuntimeId;
  label: string;
  // session のタブなら、その session。素のターミナルなら null。
  session: TopicSessionItem | null;
}

interface TerminalTabsProps {
  tabs: readonly TerminalTab[];
  selectedTerminalRuntimeId: TerminalRuntimeId | null;
  onSelectTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId | null) => void;
  onKillTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId) => void;
  // session のタブの並び替え。並び替え後のタブの session ID と、動かした session の ID。
  // 渡さなければ並び替えられない。
  onReorderSessionTabs?: (tabSessionIds: string[], movedSessionId: string) => void;
}

// ターミナルの欄のタブ列。先頭の Home タブは常にあり、掴めず、落とす先にもならない。
export function TerminalTabs({
  tabs,
  selectedTerminalRuntimeId,
  onSelectTerminalRuntime,
  onKillTerminalRuntime,
  onReorderSessionTabs,
}: TerminalTabsProps) {
  const tabSessionIds = onReorderSessionTabs
    ? tabs.flatMap((tab) => (tab.session ? [tab.session.sessionId] : []))
    : [];

  return (
    <ReorderGroup
      itemIds={tabSessionIds}
      axis="horizontal"
      onReorder={(nextTabSessionIds, movedSessionId) => {
        onReorderSessionTabs?.(nextTabSessionIds, movedSessionId);
      }}
    >
      <div className={styles.sessionTabs} role="tablist">
        <Tab
          className={`${styles.sessionTab} ${styles.sessionTabHome}`}
          compact
          label="Home"
          selected={selectedTerminalRuntimeId === null}
          onSelect={() => onSelectTerminalRuntime(null)}
        >
          <House size={14} strokeWidth={2} aria-hidden="true" />
        </Tab>
        {tabs.map(({ terminalRuntimeId, label, session }) => {
          const tab = (
            <Tab
              className={styles.sessionTab}
              label={label}
              selected={selectedTerminalRuntimeId === terminalRuntimeId}
              onSelect={() => onSelectTerminalRuntime(terminalRuntimeId)}
              trailing={
                <ReorderIgnore>
                  <IconButton
                    className={styles.sessionTabClose}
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
              {session && (
                <SessionProviderDot
                  provider={session.provider}
                  state={session.state}
                  activityState={session.activityState}
                />
              )}
              <span className={styles.sessionTabLabel}>{label}</span>
            </Tab>
          );
          return session && onReorderSessionTabs ? (
            <ReorderItem
              key={terminalRuntimeId}
              id={session.sessionId}
              draggingClassName={styles.sessionTabDragging}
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
