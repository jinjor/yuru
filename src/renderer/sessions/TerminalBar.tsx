import { GitBranch } from "lucide-react";
import { GitHubBadge } from "../github/GitHubBadge";
import { TerminalTabs, type TerminalTabsProps } from "./TerminalTabs";
import { invoke } from "../lib/ipc";
import { PanelHeader } from "../lib/PanelHeader";
import { useLive } from "../lib/useLive";
import styles from "./sessions.module.css";

interface TerminalBarProps extends TerminalTabsProps {
  currentBranch: string | null;
  worktreeId: string;
}

export function TerminalBar({
  currentBranch,
  worktreeSessions,
  selectedTerminalRuntimeId,
  worktreeId,
  onKillTerminalRuntime,
  onReorderPrimarySessions,
  onSelectTerminalRuntime,
}: TerminalBarProps) {
  const currentGitHub = useLive("worktrees:pullRequest", worktreeId).value ?? null;
  return (
    <PanelHeader className={styles.terminalBar}>
      <TerminalTabs
        worktreeSessions={worktreeSessions}
        selectedTerminalRuntimeId={selectedTerminalRuntimeId}
        onSelectTerminalRuntime={onSelectTerminalRuntime}
        onKillTerminalRuntime={onKillTerminalRuntime}
        onReorderPrimarySessions={onReorderPrimarySessions}
      />
      <div className={styles.terminalBarMeta}>
        {currentBranch && (
          <span className={styles.terminalBarBranch}>
            <GitBranch size={11} strokeWidth={2} />
            {currentBranch}
          </span>
        )}
        {currentGitHub && (
          <GitHubBadge
            item={currentGitHub}
            onClick={() => {
              void invoke("bookmarks:add", worktreeId, currentGitHub.url);
              void invoke("externalUrl:open", currentGitHub.url);
            }}
          />
        )}
      </div>
    </PanelHeader>
  );
}
