import { GitBranch, LoaderCircle, MoreVertical, Plus, Trash2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import type { PrimarySessionListItem } from "../../shared/sessions";
import type { RepoListItem, WorktreeListItem } from "../../shared/worktrees";
import { worktreeLabelText } from "./worktreeLabel";
import { GitHubBadge } from "../github/GitHubBadge";
import { SessionProviderDot } from "../sessions/SessionProviderDot";
import { EmptyState } from "../lib/EmptyState";
import { IconButton } from "../lib/IconButton";
import { ReorderGroup, ReorderHandle, ReorderIgnore, ReorderItem } from "../lib/Reorder";
import { CreateWorktreeModal } from "./CreateWorktreeModal";
import { WorktreeRemovalDialog } from "./WorktreeRemovalDialog";
import { findWorktree, sortReposByIds, sortTaskWorktreesByPaths } from "./repoListState";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import styles from "./worktrees.module.css";

interface RepoListProps {
  // 購読している一覧。
  repos: RepoListItem[];
  selectedWorktreeId: string | null;
  onSelectWorktree: (worktreeId: string) => void;
  onWorktreeRemoved: (worktreeId: string) => void;
}

// 左ペインの repo と worktree の一覧。並び替え・作成・削除はこの中で完結させる。
export function RepoList({
  repos: liveRepos,
  selectedWorktreeId,
  onSelectWorktree,
  onWorktreeRemoved,
}: RepoListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [openMenuWorktreeId, setOpenMenuWorktreeId] = useState<string | null>(null);
  // 並び替えた一覧。書き込みの返事が届くまで、購読している一覧の代わりに描く。
  const [pendingRepos, setPendingRepos] = useState<{
    token: object;
    repos: RepoListItem[];
  } | null>(null);
  const repos = pendingRepos?.repos ?? liveRepos;
  const [creationRepoPath, setCreationRepoPath] = useState<string | null>(null);
  const [removalTargetId, setRemovalTargetId] = useState<string | null>(null);
  const [removingWorktreeIds, setRemovingWorktreeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const removalTarget = findWorktree(repos, removalTargetId);

  // 一覧を update で描き替え、返す関数が呼ばれたら購読している一覧に戻す。返す関数は書き込みの
  // 返事を受けてから呼ぶ。そのときには、書き込みの結果を反映した一覧がもう届いている。
  const showReposUntilSettled = useCallback(
    (update: (current: RepoListItem[]) => RepoListItem[]): (() => void) => {
      const token = {};
      setPendingRepos((prev) => ({ token, repos: update(prev?.repos ?? liveRepos) }));
      return () => {
        setPendingRepos((prev) => (prev?.token === token ? null : prev));
      };
    },
    [liveRepos],
  );

  const handleReorderRepos = useCallback(
    (repoIds: string[]): void => {
      const settle = showReposUntilSettled((current) => sortReposByIds(current, repoIds));
      void invoke("repos:reorder", repoIds).then(settle);
    },
    [showReposUntilSettled],
  );

  const handleReorderWorktrees = useCallback(
    (repoId: string, worktreePaths: string[]): void => {
      const settle = showReposUntilSettled((current) =>
        sortTaskWorktreesByPaths(current, repoId, worktreePaths),
      );
      // ドラッグ中に worktree が増減していた場合、並びは書かれない。どちらでも購読している一覧に戻す。
      void invoke("worktrees:reorder", repoId, worktreePaths).then(settle);
    },
    [showReposUntilSettled],
  );

  const handleWorktreeRemovalReady = useCallback(
    (worktreeId: string, force: boolean): void => {
      setRemovalTargetId((prev) => (prev === worktreeId ? null : prev));
      setRemovingWorktreeIds((prev) => new Set(prev).add(worktreeId));

      // 返事が届いた時点で、消えた worktree を含まない一覧がもう届いている。
      void invoke("worktrees:executeRemoval", worktreeId, force)
        .then((result) => {
          if (result.ok) {
            onWorktreeRemoved(worktreeId);
          }
        })
        .finally(() => {
          setRemovingWorktreeIds((prev) => {
            const next = new Set(prev);
            next.delete(worktreeId);
            return next;
          });
        });
    },
    [onWorktreeRemoved],
  );

  useEffect(() => {
    if (!openMenuWorktreeId) {
      return;
    }

    const handlePointerDown = (event: PointerEvent) => {
      if (listRef.current?.contains(event.target as Node)) {
        return;
      }
      setOpenMenuWorktreeId(null);
    };

    window.addEventListener("pointerdown", handlePointerDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [openMenuWorktreeId]);

  if (repos.length === 0) {
    return <EmptyState>No repositories</EmptyState>;
  }

  return (
    <>
      <ReorderGroup itemIds={repos.map((repo) => repo.id)} onReorder={handleReorderRepos}>
        <div
          ref={listRef}
          className={styles.repoList}
          role="list"
          aria-label="Repos"
          onClick={() => setOpenMenuWorktreeId(null)}
        >
          {repos.map((repo) => (
            <ReorderItem key={repo.id} id={repo.id} draggingClassName={styles.repoGroupDragging}>
              <RepoGroup
                repo={repo}
                selectedWorktreeId={selectedWorktreeId}
                removingWorktreeIds={removingWorktreeIds}
                openMenuWorktreeId={openMenuWorktreeId}
                setOpenMenuWorktreeId={setOpenMenuWorktreeId}
                onCreateWorktree={setCreationRepoPath}
                onSelectWorktree={onSelectWorktree}
                onRequestRemoveWorktree={setRemovalTargetId}
                onReorderWorktrees={handleReorderWorktrees}
              />
            </ReorderItem>
          ))}
        </div>
      </ReorderGroup>
      {creationRepoPath && (
        <CreateWorktreeModal
          repoPath={creationRepoPath}
          onCancel={() => setCreationRepoPath(null)}
          onCreated={(worktreeId) => {
            setCreationRepoPath(null);
            onSelectWorktree(worktreeId);
          }}
        />
      )}
      {removalTarget && (
        <WorktreeRemovalDialog
          worktree={removalTarget}
          topOffset={120}
          onClose={() => setRemovalTargetId(null)}
          onReady={handleWorktreeRemovalReady}
        />
      )}
    </>
  );
}

interface RepoGroupProps {
  repo: RepoListItem;
  selectedWorktreeId: string | null;
  removingWorktreeIds: ReadonlySet<string>;
  openMenuWorktreeId: string | null;
  setOpenMenuWorktreeId: Dispatch<SetStateAction<string | null>>;
  onCreateWorktree: (repoPath: string) => void;
  onSelectWorktree: (worktreeId: string) => void;
  onRequestRemoveWorktree: (worktreeId: string) => void;
  onReorderWorktrees: (repoId: string, worktreePaths: string[]) => void;
}

function RepoGroup({
  repo,
  selectedWorktreeId,
  removingWorktreeIds,
  openMenuWorktreeId,
  setOpenMenuWorktreeId,
  onCreateWorktree,
  onSelectWorktree,
  onRequestRemoveWorktree,
  onReorderWorktrees,
}: RepoGroupProps) {
  const renderCard = (worktree: WorktreeListItem) => (
    <WorktreeCard
      worktree={worktree}
      selectedWorktreeId={selectedWorktreeId}
      isRemoving={removingWorktreeIds.has(worktree.worktreeId)}
      isMenuOpen={openMenuWorktreeId === worktree.worktreeId}
      onCloseMenu={() => setOpenMenuWorktreeId(null)}
      onToggleMenu={() => {
        setOpenMenuWorktreeId((prev) =>
          prev === worktree.worktreeId ? null : worktree.worktreeId,
        );
      }}
      onSelectWorktree={onSelectWorktree}
      onRequestRemoveWorktree={onRequestRemoveWorktree}
    />
  );

  return (
    <div className={styles.repoGroup} role="listitem" aria-label={repo.repoPath}>
      {/* 掴むのは repo のヘッダ行だけで、動くのは配下の worktree を含む repo group 全体。 */}
      <ReorderHandle>
        <div className={styles.repoRow} title={repo.repoPath}>
          <div className={styles.repoRowText}>
            <span className={styles.repoName} role="heading" aria-level={3}>
              {repo.repoPath.split("/").pop() || repo.repoPath}
            </span>
            <span className={styles.repoPath}>{repo.repoPath}</span>
          </div>
          <ReorderIgnore>
            <IconButton
              className={styles.repoRowNewBtn}
              label="New worktree"
              onClick={() => onCreateWorktree(repo.repoPath)}
            >
              <Plus size={15} strokeWidth={2} aria-hidden="true" />
            </IconButton>
          </ReorderIgnore>
        </div>
      </ReorderHandle>
      {/* 並び替えは repo をまたがないので、掴めるのはこの repo の task worktree だけ。 */}
      <ReorderGroup
        itemIds={repo.taskWorktrees.map((worktree) => worktree.worktreePath)}
        onReorder={(worktreePaths) => onReorderWorktrees(repo.id, worktreePaths)}
      >
        {/* 選んだ worktree の画面を右に出す。選ばれている 1 枚が aria-selected になる。 */}
        <div className={styles.repoTaskWorktrees} role="listbox" aria-label="Worktrees">
          {/* main worktree は常に先頭なので掴めず、落とす先にもならない。 */}
          {renderCard(repo.mainWorktree)}
          {repo.taskWorktrees.map((worktree) => (
            <ReorderItem
              key={worktree.worktreeId}
              id={worktree.worktreePath}
              draggingClassName={styles.taskWorktreeCardDragging}
            >
              {renderCard(worktree)}
            </ReorderItem>
          ))}
        </div>
      </ReorderGroup>
    </div>
  );
}

interface WorktreeCardProps {
  worktree: WorktreeListItem;
  selectedWorktreeId: string | null;
  isRemoving: boolean;
  isMenuOpen: boolean;
  onCloseMenu: () => void;
  onToggleMenu: () => void;
  onSelectWorktree: (worktreeId: string) => void;
  onRequestRemoveWorktree: (worktreeId: string) => void;
}

function WorktreeCard({
  worktree,
  selectedWorktreeId,
  isRemoving,
  isMenuOpen,
  onCloseMenu,
  onToggleMenu,
  onSelectWorktree,
  onRequestRemoveWorktree,
}: WorktreeCardProps) {
  // カードが受け取るのは worktree の骨組みだけで、session と PR は自分で取得・購読する。
  const worktreeSessions = useLive("sessions:worktreeSessions", worktree.worktreeId).value;
  const pullRequest = useLive("worktrees:pullRequest", worktree.worktreeId).value ?? null;
  const primarySession = worktreeSessions?.primarySessions[0];
  const isSelected = selectedWorktreeId === worktree.worktreeId;
  const isPrimarySessionActive = primarySession?.state === "active";
  // main worktree は削除対象外。task worktree にだけ ︙ メニューを出す。
  const showOverflowMenu = worktree.isMainWorktree !== true && !isRemoving;

  const selectWorktree = () => {
    if (isRemoving) {
      return;
    }
    onCloseMenu();
    onSelectWorktree(worktree.worktreeId);
  };

  const handleCardClick = (event: MouseEvent<HTMLDivElement>) => {
    event.stopPropagation();
    selectWorktree();
  };

  const handleCardKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    selectWorktree();
  };

  return (
    <div
      className={[
        styles.taskWorktreeCard,
        primarySession ? styles.hasPrimary : "",
        isPrimarySessionActive ? "" : styles.inactive,
        isSelected ? styles.selected : "",
        isMenuOpen ? styles.actionOpen : "",
        isRemoving ? styles.removing : "",
      ].join(" ")}
      title={worktree.worktreePath}
      role="option"
      aria-selected={isSelected}
      aria-disabled={isRemoving}
      tabIndex={isRemoving ? -1 : 0}
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
    >
      {showOverflowMenu && (
        <ReorderIgnore>
          <IconButton
            className={styles.taskWorktreeOverflow}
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
      {isMenuOpen && (
        <ReorderIgnore>
          <WorktreeCardMenu
            onRemove={() => {
              onCloseMenu();
              onRequestRemoveWorktree(worktree.worktreeId);
            }}
            onClick={(event) => event.stopPropagation()}
          />
        </ReorderIgnore>
      )}
      <div className={styles.taskWorktreeSummary}>
        <span className={styles.taskWorktreeHeading}>
          <span className={styles.taskWorktreeName} title={worktreeLabelText(worktree)}>
            {renderWorktreeLabel(worktree)}
          </span>
          {worktree.isMainWorktree === true && worktree.headCommittedAt !== undefined && (
            <time
              className={styles.taskWorktreeHeadTime}
              dateTime={new Date(worktree.headCommittedAt).toISOString()}
            >
              {formatHeadCommittedAt(worktree.headCommittedAt)}
            </time>
          )}
          {pullRequest && <GitHubBadge item={pullRequest} />}
        </span>
        {isRemoving ? (
          <span className={styles.taskWorktreeRemoving}>
            <LoaderCircle size={12} strokeWidth={2} aria-hidden="true" />
            Removing…
          </span>
        ) : primarySession ? (
          <PrimarySessionSummary primarySession={primarySession} />
        ) : (
          <span className={styles.taskWorktreeHint}>
            {worktree.isMainWorktree === true ? "terminal" : "no session"}
          </span>
        )}
      </div>
    </div>
  );
}

interface PrimarySessionSummaryProps {
  primarySession: PrimarySessionListItem;
}

function PrimarySessionSummary({ primarySession }: PrimarySessionSummaryProps) {
  const preview = primarySession.preview || "(no messages)";
  return (
    <span className={styles.taskWorktreeSessionRow}>
      <SessionProviderDot
        kind="primary"
        provider={primarySession.provider}
        state={primarySession.state}
        activityState={primarySession.activityState}
      />
      <span className={styles.taskWorktreeSessionPreview} title={preview}>
        {preview}
      </span>
    </span>
  );
}

interface WorktreeCardMenuProps {
  onRemove: () => void;
  onClick: (event: MouseEvent<HTMLDivElement>) => void;
}

function WorktreeCardMenu({ onRemove, onClick }: WorktreeCardMenuProps) {
  return (
    <div className={styles.taskWorktreeMenu} role="menu" onClick={onClick}>
      <button
        type="button"
        className={styles.taskWorktreeMenuItem}
        role="menuitem"
        onClick={onRemove}
        title="Remove this worktree"
      >
        <Trash2 size={14} strokeWidth={2} aria-hidden="true" />
        Remove worktree…
      </button>
    </div>
  );
}

function renderWorktreeLabel(worktree: WorktreeListItem): ReactNode {
  const text = worktreeLabelText(worktree);
  if (!worktree.branch || !worktree.headSha) {
    return text;
  }
  return (
    <>
      <GitBranch
        className={styles.taskWorktreeBranchIcon}
        size={12}
        strokeWidth={2}
        aria-hidden="true"
      />
      {text}
    </>
  );
}

function formatHeadCommittedAt(timestamp: number): string {
  const date = new Date(timestamp);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getMonth() + 1}/${date.getDate()} ${pad(date.getHours())}:${pad(
    date.getMinutes(),
  )}`;
}
