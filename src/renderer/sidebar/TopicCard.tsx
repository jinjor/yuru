import {
  GitBranch,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  LoaderCircle,
  MoreVertical,
  Pencil,
  X,
} from "lucide-react";
import type { KeyboardEvent, MouseEvent, ReactNode } from "react";
import type { TopicSessionItem } from "../../shared/sessions";
import type { TopicListItem, TopicPullRequestCounts } from "../../shared/workspace";
import type { WorktreeListItem } from "../../shared/worktrees";
import { SessionProviderDot } from "../sessions/SessionProviderDot";
import { worktreeLabelText } from "../worktrees/worktreeLabel";
import { IconButton } from "../lib/IconButton";
import { ReorderIgnore } from "../lib/Reorder";
import { useLive } from "../lib/useLive";
import styles from "./sidebar.module.css";

interface CardProps {
  label: string;
  title: string;
  selected: boolean;
  busy: boolean;
  menuOpen: boolean;
  onSelect: () => void;
  children: ReactNode;
}

// main と topic のカードの外枠。クリックと Enter / Space で選ぶ。
function Card({ label, title, selected, busy, menuOpen, onSelect, children }: CardProps) {
  const select = (): void => {
    if (!busy) {
      onSelect();
    }
  };
  return (
    <div
      className={[
        styles.card,
        selected ? styles.selected : "",
        menuOpen ? styles.actionOpen : "",
        busy ? styles.busy : "",
      ].join(" ")}
      title={title}
      role="option"
      aria-label={label}
      aria-selected={selected}
      aria-disabled={busy}
      tabIndex={busy ? -1 : 0}
      onClick={(event: MouseEvent<HTMLDivElement>) => {
        event.stopPropagation();
        select();
      }}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== "Enter" && event.key !== " ") {
          return;
        }
        event.preventDefault();
        select();
      }}
    >
      {children}
    </div>
  );
}

interface MainCardProps {
  worktree: WorktreeListItem;
  selected: boolean;
  onSelect: () => void;
}

// repo の先頭に固定される main のカード。repo のルートの素のターミナルを開く。
export function MainCard({ worktree, selected, onSelect }: MainCardProps) {
  const label = worktreeLabelText(worktree);
  return (
    <Card
      label="main"
      title={worktree.worktreePath}
      selected={selected}
      busy={false}
      menuOpen={false}
      onSelect={onSelect}
    >
      <div className={styles.cardSummary}>
        <span className={styles.cardHeading}>
          <span className={styles.cardName} title={label}>
            {worktree.branch && worktree.headSha && (
              <GitBranch
                className={styles.cardBranchIcon}
                size={12}
                strokeWidth={2}
                aria-hidden="true"
              />
            )}
            {label}
          </span>
          {worktree.headCommittedAt !== undefined && (
            <time
              className={styles.cardHeadTime}
              dateTime={new Date(worktree.headCommittedAt).toISOString()}
            >
              {formatHeadCommittedAt(worktree.headCommittedAt)}
            </time>
          )}
        </span>
        <span className={styles.cardHint}>terminal</span>
      </div>
    </Card>
  );
}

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

// topic のカード。名前、session ごとの状態と最新のメッセージ、worktree の PR の集計を出す。
// session と PR はカードが自分で購読する。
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
  const sessions = useLive("sessions:topicSessions", topic.topicId).value?.sessions;
  const pullRequests = useLive("workspace:topicPullRequests", topic.topicId).value;
  return (
    <Card
      label={topic.name}
      title={topic.name}
      selected={selected}
      busy={closing}
      menuOpen={menuOpen}
      onSelect={onSelect}
    >
      {!closing && (
        <ReorderIgnore>
          <IconButton
            className={styles.cardOverflow}
            label="More actions"
            onClick={(event) => {
              event.stopPropagation();
              onToggleMenu();
            }}
          >
            <MoreVertical size={15} strokeWidth={2} aria-hidden="true" />
          </IconButton>
        </ReorderIgnore>
      )}
      {menuOpen && (
        <ReorderIgnore>
          <TopicCardMenu onRename={onRename} onClose={onClose} />
        </ReorderIgnore>
      )}
      <div className={styles.cardSummary}>
        <span className={`${styles.cardHeading} ${styles.hasOverflow}`}>
          <span className={styles.cardName}>{topic.name}</span>
        </span>
        {closing ? (
          <span className={styles.cardProgress}>
            <LoaderCircle size={12} strokeWidth={2} aria-hidden="true" />
            Closing…
          </span>
        ) : sessions && sessions.length > 0 ? (
          <div className={styles.topicSessions} role="list" aria-label="Sessions">
            {sessions.map((session) => (
              <TopicSessionRow key={session.sessionId} session={session} />
            ))}
          </div>
        ) : (
          <span className={styles.cardHint}>{sessions ? "no session" : ""}</span>
        )}
        {pullRequests && <PullRequestSummary counts={pullRequests} />}
      </div>
    </Card>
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

// 状態ごとの PR の数。0 件の状態は出さず、1 件も無ければ行ごと出さない。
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

function formatHeadCommittedAt(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}
