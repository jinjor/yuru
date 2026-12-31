import { GitBranch } from "lucide-react";
import type { WorktreeListItem } from "../../../../shared/worktrees";
import { formatGitHeadLabel } from "../../../lib/format";
import { SidebarCard } from "../SidebarCard";
import styles from "./MainCard.module.css";

interface MainCardProps {
  worktree: WorktreeListItem;
  selected: boolean;
  onSelect: () => void;
}

export function MainCard({ worktree, selected, onSelect }: MainCardProps) {
  const label = formatGitHeadLabel(worktree.branch, worktree.headSha);
  return (
    <SidebarCard
      label="main"
      title={worktree.worktreePath}
      selected={selected}
      onSelect={onSelect}
      nameTitle={label}
      name={
        <>
          {worktree.branch && worktree.headSha && (
            <GitBranch
              className={styles.cardBranchIcon}
              size={12}
              strokeWidth={2}
              aria-hidden="true"
            />
          )}
          {label}
        </>
      }
      headingAside={
        worktree.headCommittedAt !== undefined && (
          <time
            className={styles.cardHeadTime}
            dateTime={new Date(worktree.headCommittedAt).toISOString()}
          >
            {formatHeadCommittedAt(worktree.headCommittedAt)}
          </time>
        )
      }
      hint="terminal"
    />
  );
}

function formatHeadCommittedAt(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}
