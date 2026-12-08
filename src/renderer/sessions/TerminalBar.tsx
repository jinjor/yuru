import { GitBranch } from "lucide-react";
import { GitHubBadge } from "../github/GitHubBadge";
import { TerminalTabs, type TerminalTabsProps } from "./TerminalTabs";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";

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
    <div className="panel-header terminal-bar">
      <TerminalTabs
        worktreeSessions={worktreeSessions}
        selectedTerminalRuntimeId={selectedTerminalRuntimeId}
        onSelectTerminalRuntime={onSelectTerminalRuntime}
        onKillTerminalRuntime={onKillTerminalRuntime}
        onReorderPrimarySessions={onReorderPrimarySessions}
      />
      <div className="terminal-bar-meta">
        {currentBranch && (
          <span className="terminal-bar-branch">
            <GitBranch size={11} strokeWidth={2} />
            {currentBranch}
          </span>
        )}
        {currentGitHub && (
          <GitHubBadge
            item={currentGitHub}
            onClick={() => {
              void invoke("bookmarks:add", worktreeId, currentGitHub.url).catch((error) => {
                console.error("Failed to bookmark pull request URL.", error);
              });
              void invoke("externalUrl:open", currentGitHub.url).catch((error) => {
                console.error("Failed to open pull request URL.", error);
              });
            }}
          />
        )}
      </div>
    </div>
  );
}
