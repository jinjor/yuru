import {
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  MoreVertical,
  Pencil,
  X,
} from "lucide-react";
import type { TopicSessionItem, TopicSessions } from "../../../../shared/sessions";
import type { TopicListItem, TopicPullRequestCounts } from "../../../../shared/topics";
import { SessionProviderDot } from "../../SessionProviderDot";
import { IconButton } from "../../../lib/IconButton";
import { ReorderIgnore } from "../../../lib/Reorder";
import { useLive } from "../../../lib/useLive";
import { SidebarCard } from "../SidebarCard";
import styles from "./TopicCard.module.css";

interface TopicCardProps {
  topic: TopicListItem;
  selected: boolean;
  closing: boolean;
  menuOpen: boolean;
  onSelect: () => void;
  onToggleMenu: () => void;
  onRename: () => void;
  onClose: () => void;
}

function formatTopicHint({ sessions, terminals }: TopicSessions): string | null {
  const count = terminals.length;
  if (count === 0) {
    return sessions.length > 0 ? null : "no session";
  }
  const terminalsLabel = count === 1 ? "terminal" : `${count} terminals`;
  return sessions.length > 0 ? `+ ${terminalsLabel}` : `${terminalsLabel} only`;
}

export function TopicCard({
  topic,
  selected,
  closing,
  menuOpen,
  onSelect,
  onToggleMenu,
  onRename,
  onClose,
}: TopicCardProps) {
  const topicSessions = useLive("sessions:topicSessions", topic.topicId).value;
  const pullRequests = useLive("topics:pullRequests", topic.topicId).value;
  const sessions = topicSessions?.sessions ?? [];
  const hint = topicSessions ? formatTopicHint(topicSessions) : "";
  return (
    <SidebarCard
      reorderId={topic.topicId}
      name={topic.name}
      selected={selected}
      busy={closing}
      menuOpen={menuOpen}
      onSelect={onSelect}
      overflow={
        !closing && (
          <ReorderIgnore>
            <IconButton
              label="More actions"
              onClick={(event) => {
                event.stopPropagation();
                onToggleMenu();
              }}
            >
              <MoreVertical size={15} strokeWidth={2} aria-hidden="true" />
            </IconButton>
          </ReorderIgnore>
        )
      }
      menu={
        menuOpen && (
          <ReorderIgnore>
            <TopicCardMenu onRename={onRename} onClose={onClose} />
          </ReorderIgnore>
        )
      }
    >
      {closing ? (
        <span className={styles.cardProgress}>
          <LoaderCircle size={12} strokeWidth={2} aria-hidden="true" />
          Closing…
        </span>
      ) : (
        <>
          {sessions.length > 0 && (
            <div className={styles.topicSessions} role="list" aria-label="Sessions">
              {sessions.map((session) => (
                <TopicSessionRow key={session.sessionId} session={session} />
              ))}
            </div>
          )}
          {hint !== null && <span className={styles.topicHint}>{hint}</span>}
        </>
      )}
      {pullRequests && <PullRequestSummary counts={pullRequests} />}
    </SidebarCard>
  );
}

function TopicSessionRow({ session }: { session: TopicSessionItem }) {
  const preview = session.preview || "(no messages)";
  return (
    <div
      className={`${styles.topicSessionRow} ${session.state === "inactive" ? styles.inactive : ""}`}
      role="listitem"
    >
      <SessionProviderDot
        provider={session.provider}
        state={session.state}
        activityState={session.activityState}
      />
      <span className={styles.topicSessionPreview} title={preview}>
        {preview}
      </span>
    </div>
  );
}

const PULL_REQUEST_STATE_CLASSES: Record<keyof TopicPullRequestCounts, string> = {
  open: styles.open,
  draft: styles.draft,
  merged: styles.merged,
  closed: styles.closed,
};

const PULL_REQUEST_PILLS = [
  { state: "open", label: "Open", Icon: GitPullRequest },
  { state: "draft", label: "Draft", Icon: GitPullRequestDraft },
  { state: "merged", label: "Merged", Icon: GitMerge },
  { state: "closed", label: "Closed", Icon: GitPullRequestClosed },
] as const;

function PullRequestSummary({ counts }: { counts: TopicPullRequestCounts }) {
  const pills = PULL_REQUEST_PILLS.filter(({ state }) => counts[state] > 0);
  if (pills.length === 0) {
    return null;
  }
  return (
    <div className={styles.pullRequestSummary} role="list" aria-label="Pull requests">
      {pills.map(({ state, label, Icon }) => (
        <span
          key={state}
          className={`${styles.pullRequestPill} ${PULL_REQUEST_STATE_CLASSES[state]}`}
          role="listitem"
          title={`${label} ${counts[state]}`}
          aria-label={`${label} ${counts[state]}`}
        >
          <Icon size={10} strokeWidth={2.2} aria-hidden="true" />
          {counts[state]}
        </span>
      ))}
    </div>
  );
}

interface TopicCardMenuProps {
  onRename: () => void;
  onClose: () => void;
}

function TopicCardMenu({ onRename, onClose }: TopicCardMenuProps) {
  return (
    <div className={styles.topicCardMenu} role="menu" onClick={(event) => event.stopPropagation()}>
      <button type="button" className={styles.topicCardMenuItem} role="menuitem" onClick={onRename}>
        <Pencil size={14} strokeWidth={2} aria-hidden="true" />
        Rename topic…
      </button>
      <button
        type="button"
        className={`${styles.topicCardMenuItem} ${styles.danger}`}
        role="menuitem"
        onClick={onClose}
      >
        <X size={14} strokeWidth={2} aria-hidden="true" />
        Close topic…
      </button>
    </div>
  );
}
