import { useEffect, useRef, useState } from "react";
import type { PullRequestSummary } from "../../../../shared/github";
import type { GitBlame, GitBlameCommit } from "../../../../shared/preview";
import { GitHubBadge } from "../../GitHubBadge";
import { formatRelativeTime } from "../../../lib/format";
import { invoke } from "../../../lib/ipc";
import styles from "./BlameAnnotation.module.css";

const CARD_OPEN_DELAY_MS = 300;
const CARD_CLOSE_DELAY_MS = 200;

export type BlameLoad =
  | { status: "loading" }
  | { status: "ready"; blame: GitBlame | null }
  | { status: "failed" };

export interface CommitDetails {
  message: string | null;
  pullRequests: PullRequestSummary[] | null;
}

interface BlameAnnotationProps {
  load: BlameLoad;
  commitDetails: ReadonlyMap<string, CommitDetails>;
  onOpenCard: (oid: string) => void;
  lineNumber: number;
}

export function BlameAnnotation({
  load,
  commitDetails,
  onOpenCard,
  lineNumber,
}: BlameAnnotationProps) {
  if (load.status === "loading") {
    return (
      <span className={styles.blameAnnotation} role="note" aria-label="Blame">
        Loading blame…
      </span>
    );
  }
  if (load.status === "failed") {
    return (
      <span className={styles.blameAnnotation} role="note" aria-label="Blame">
        Blame is not available
      </span>
    );
  }
  if (load.blame === null) {
    return null;
  }

  const commitIndex = load.blame.commitIndexByLine[lineNumber - 1];
  if (commitIndex === undefined) {
    return null;
  }
  if (commitIndex === null) {
    return (
      <span className={styles.blameAnnotation} role="note" aria-label="Blame">
        Not committed yet
      </span>
    );
  }
  const commit = load.blame.commits[commitIndex];
  if (commit.historyTruncated) {
    return (
      <span className={styles.blameAnnotation} role="note" aria-label="Blame">
        No history in this shallow clone
      </span>
    );
  }
  return (
    <CommitAnnotation
      key={commit.oid}
      commit={commit}
      details={commitDetails.get(commit.oid)}
      onOpenCard={onOpenCard}
    />
  );
}

interface CommitAnnotationProps {
  commit: GitBlameCommit;
  details: CommitDetails | undefined;
  onOpenCard: (oid: string) => void;
}

function CommitAnnotation({ commit, details, onOpenCard }: CommitAnnotationProps) {
  const [isCardOpen, setIsCardOpen] = useState(false);
  const [shownAt] = useState(() => Date.now());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduledCardOpenRef = useRef(false);

  const setCardOpenLater = (open: boolean, delayMs: number): void => {
    scheduledCardOpenRef.current = open;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      setIsCardOpen(open);
      if (open) {
        onOpenCard(commit.oid);
      }
    }, delayMs);
  };

  useEffect(
    () => () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    },
    [],
  );

  return (
    <span
      className={`${styles.blameAnnotation} ${styles.commitAnnotation}`}
      role="note"
      aria-label="Blame"
      onMouseMove={() => {
        if (!scheduledCardOpenRef.current) {
          setCardOpenLater(true, CARD_OPEN_DELAY_MS);
        }
      }}
      onMouseLeave={() => setCardOpenLater(false, CARD_CLOSE_DELAY_MS)}
    >
      {commit.author}, {formatRelativeTime(commit.authorTimeMs, shownAt)} • {commit.summary}
      {isCardOpen && <CommitDetailsCard commit={commit} details={details} />}
    </span>
  );
}

function showPopover(element: HTMLElement | null): void {
  element?.showPopover();
}

function openPullRequest(url: string): void {
  void invoke("externalUrl:open", url);
}

function CommitDetailsCard({
  commit,
  details,
}: {
  commit: GitBlameCommit;
  details: CommitDetails | undefined;
}) {
  const message = details?.message ?? commit.summary;
  const pullRequests = details?.pullRequests;

  return (
    <div
      ref={showPopover}
      popover="manual"
      className={styles.commitDetailsCard}
      role="dialog"
      aria-label="Commit details"
    >
      <div className={styles.commitDetailsCardMessage}>{message}</div>
      <div className={styles.commitDetailsCardMeta}>
        <span>{commit.author}</span>
        <span>{new Date(commit.authorTimeMs).toLocaleString()}</span>
        <span className={styles.commitDetailsCardOid}>{commit.oid.slice(0, 7)}</span>
      </div>
      {pullRequests && pullRequests.length > 0 && (
        <ul className={styles.commitDetailsCardPullRequests}>
          {pullRequests.map(({ status, title, bodyText }) => (
            <li key={status.url}>
              <div className={styles.commitDetailsCardPullRequestHeading}>
                <GitHubBadge item={status} onClick={() => openPullRequest(status.url)} />
                <button
                  type="button"
                  className={styles.commitDetailsCardPullRequestTitle}
                  title={status.url}
                  onClick={() => openPullRequest(status.url)}
                >
                  {title}
                </button>
              </div>
              {bodyText.trim() && (
                <p className={styles.commitDetailsCardPullRequestBody}>{bodyText.trim()}</p>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
