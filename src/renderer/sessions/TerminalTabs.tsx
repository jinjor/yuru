import { Fragment } from "react";
import { House, X } from "lucide-react";
import type { WorktreeSessions } from "../../shared/sessions";
import type { TerminalRuntimeId } from "../../shared/terminal-runtimes";
import { SessionProviderDot } from "./SessionProviderDot";
import { IconButton } from "../lib/IconButton";
import { ReorderGroup, ReorderIgnore, ReorderItem } from "../lib/Reorder";
import { Tab } from "../lib/Tab";
import { toPrimarySessionOrder } from "./primarySessionOrder";
import styles from "./sessions.module.css";

export interface TerminalTabsProps {
  // まだ届いていなければ undefined。
  worktreeSessions: WorktreeSessions | undefined;
  selectedTerminalRuntimeId: TerminalRuntimeId | null;
  onSelectTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId | null) => void;
  onKillTerminalRuntime: (terminalRuntimeId: TerminalRuntimeId) => void;
  // タブの並び替え。渡すのはホームと同じ、この worktree の全 primary session の key。
  onReorderPrimarySessions: (agentSessionKeys: string[]) => void;
}

export function TerminalTabs({
  worktreeSessions,
  selectedTerminalRuntimeId,
  onSelectTerminalRuntime,
  onKillTerminalRuntime,
  onReorderPrimarySessions,
}: TerminalTabsProps) {
  // 届くまでは、どの runtime が動いているか分からないので、Home タブだけを出す。
  const activeTerminalRuntimeIds = worktreeSessions?.activeTerminalRuntimeIds ?? [];
  const primarySessions = worktreeSessions?.primarySessions ?? [];

  const activeTerminalRuntimeIdSet = new Set(activeTerminalRuntimeIds);
  const primaryTerminalRuntimeIds = primarySessions.flatMap((session) => {
    const terminalRuntimeId = session.activeTerminalRuntimeId;
    return terminalRuntimeId && activeTerminalRuntimeIdSet.has(terminalRuntimeId)
      ? [terminalRuntimeId]
      : [];
  });
  const primaryTerminalRuntimeIdSet = new Set(primaryTerminalRuntimeIds);
  const orderedTerminalRuntimeIds = [
    ...primaryTerminalRuntimeIds,
    ...activeTerminalRuntimeIds.filter(
      (terminalRuntimeId) => !primaryTerminalRuntimeIdSet.has(terminalRuntimeId),
    ),
  ];

  // 並び替えの ID はホームと同じ agentSessionKey。掴めるのは primary session のタブだけで、
  // Home タブと primary でない runtime のタブは掴めず、落とす先にもならない。
  const tabKeys = primarySessions.flatMap((session) =>
    session.agentSessionKey !== null &&
    session.activeTerminalRuntimeId !== null &&
    activeTerminalRuntimeIdSet.has(session.activeTerminalRuntimeId)
      ? [session.agentSessionKey]
      : [],
  );
  const handleReorderTabs = (nextTabKeys: string[], movedKey: string): void => {
    const primarySessionKeys = primarySessions.flatMap((session) =>
      session.agentSessionKey === null ? [] : [session.agentSessionKey],
    );
    onReorderPrimarySessions(toPrimarySessionOrder(primarySessionKeys, nextTabKeys, movedKey));
  };

  return (
    <ReorderGroup itemIds={tabKeys} axis="horizontal" onReorder={handleReorderTabs}>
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
        {orderedTerminalRuntimeIds.map((terminalRuntimeId) => {
          const session = primarySessions.find(
            (candidate) => candidate.activeTerminalRuntimeId === terminalRuntimeId,
          );
          const label = session?.preview || (session ? "(no messages)" : "Terminal");
          const selected = selectedTerminalRuntimeId === terminalRuntimeId;
          const agentSessionKey = session?.agentSessionKey;
          const tab = (
            <Tab
              className={styles.sessionTab}
              label={label}
              selected={selected}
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
                  kind="primary"
                  provider={session.provider}
                  state={session.state}
                  activityState={session.activityState}
                />
              )}
              <span className={styles.sessionTabLabel}>{label}</span>
            </Tab>
          );
          return agentSessionKey ? (
            <ReorderItem
              key={terminalRuntimeId}
              id={agentSessionKey}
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
