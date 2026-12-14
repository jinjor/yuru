import { useEffect, useRef, useState } from "react";
import type { PullRequestSummary } from "../../../shared/github";
import type { GitBlame, GitBlameCommit } from "../../../shared/preview";
import { GitHubBadge } from "../../github/GitHubBadge";
import { formatRelativeTime } from "../../lib/format";
import { invoke } from "../../lib/ipc";
import styles from "./BlameAnnotation.module.css";

const CARD_OPEN_DELAY_MS = 300;
const CARD_CLOSE_DELAY_MS = 200;

// 表示中のファイルの blame の読み込み状態。
export type BlameLoad =
  | { status: "loading" }
  // blame が null なのは、表示側にファイルが無いとき。
  | { status: "ready"; blame: GitBlame | null }
  | { status: "failed" };

// カードの中身。undefined は取得中、null は取れなかったこと。
export interface CommitDetails {
  message: string | null | undefined;
  pullRequests: PullRequestSummary[] | null | undefined;
}

interface BlameAnnotationProps {
  load: BlameLoad;
  commitDetails: ReadonlyMap<string, CommitDetails>;
  onOpenCard: (oid: string) => void;
  // 表示側の行番号。
  lineNumber: number;
}

// フォーカス行の行末に出す注記。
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

  // 末尾の改行の後ろの行は、git の数え方では行ではないので blame に無い。
  const commitIndex = load.blame.lines[lineNumber - 1];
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
    // 取り直しで行の commit が変わったら、カードの開閉や相対時刻の基準も作り直す。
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

// ホバーでカードを開く。カードは注記の子要素なので、注記からカードへポインタを移しても
// 注記の mouseleave にはならない。間の隙間を通る分だけ閉じるのを遅らせる。
// クリックした場所に注記が出ると、ポインタを動かしていなくても mouseenter が来るので、
// 開くのは注記の上でマウスが動いてからにする。
function CommitAnnotation({ commit, details, onOpenCard }: CommitAnnotationProps) {
  const [isCardOpen, setIsCardOpen] = useState(false);
  // 相対時刻は、注記が出た時点を基準にする。
  const [shownAt] = useState(() => Date.now());
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 待っている切り替えが済んだ後に、カードが開いているか。
  const willBeOpenRef = useRef(false);

  const setCardOpenLater = (open: boolean, delayMs: number): void => {
    willBeOpenRef.current = open;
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
        if (!willBeOpenRef.current) {
          setCardOpenLater(true, CARD_OPEN_DELAY_MS);
        }
      }}
      onMouseLeave={() => setCardOpenLater(false, CARD_CLOSE_DELAY_MS)}
    >
      {commit.author}, {formatRelativeTime(commit.authorTime, shownAt)} • {commit.summary}
      {isCardOpen && <CommitDetailsCard commit={commit} details={details} />}
    </span>
  );
}

// ソース表示のスクロール領域に切り取られないよう、カードは top layer に出す。
// 位置は CSS の anchor positioning で注記に合わせる。ref の関数が描画ごとに変わると
// 開き直しになるので、モジュールの関数にしておく。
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
  // メッセージ全文が届くまで (または取れなかったとき) は、blame に載っている 1 行目を出す。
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
        <span>{new Date(commit.authorTime).toLocaleString()}</span>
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
