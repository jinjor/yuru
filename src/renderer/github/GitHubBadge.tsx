import { type MouseEvent as ReactMouseEvent } from "react";
import { CircleDot, GitPullRequest } from "lucide-react";
import type { GitHubItem } from "../../shared/github";
import { gitHubBadgeLabel } from "./githubBadgeLabel";
import styles from "./GitHubBadge.module.css";

interface GitHubBadgeProps {
  item: GitHubItem;
  onClick?: (event: ReactMouseEvent<HTMLButtonElement>) => void;
}

const STATE_CLASSES: Record<GitHubItem["state"], string> = {
  open: styles.open,
  draft: styles.draft,
  merged: styles.merged,
  closed: styles.closed,
};

// GitHub の Issue / PR の状態バッジ。アイコンが種別を、色とラベルが状態を表す。
export function GitHubBadge({ item, onClick }: GitHubBadgeProps) {
  const Icon = item.kind === "issue" ? CircleDot : GitPullRequest;
  const className = [
    styles.gitHubBadge,
    item.kind === "issue" ? styles.issue : "",
    STATE_CLASSES[item.state],
  ].join(" ");

  if (onClick) {
    return (
      <button
        type="button"
        className={`${className} ${styles.interactive}`}
        onClick={onClick}
        title={item.url}
      >
        <Icon size={11} strokeWidth={2} aria-hidden="true" />
        {gitHubBadgeLabel(item)}
      </button>
    );
  }

  return (
    <span className={className} title={item.url}>
      <Icon size={11} strokeWidth={2} aria-hidden="true" />
      {gitHubBadgeLabel(item)}
    </span>
  );
}
