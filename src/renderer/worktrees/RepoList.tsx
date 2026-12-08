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
  type RefObject,
  type SetStateAction,
} from "react";
import type { PrimarySessionListItem } from "../../shared/sessions";
import type { RepoListItem, WorktreeListItem } from "../../shared/worktrees";
import { worktreeLabelText } from "./worktreeLabel";
import { GitHubBadge } from "../github/GitHubBadge";
import { SessionProviderDot } from "../sessions/SessionProviderDot";
import { EmptyState } from "../lib/EmptyState";
import { IconButton } from "../lib/IconButton";
import { useReorderDrag, type ReorderDrag } from "../lib/useReorderDrag";
import { useWorktreeDetail } from "./useWorktreeDetail";
import { CreateWorktreeModal } from "./CreateWorktreeModal";
import { WorktreeRemovalDialog } from "./WorktreeRemovalDialog";
import { findWorktree, sortReposByIds, sortTaskWorktreesByPaths } from "./repoListState";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";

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
      invoke("repos:reorder", repoIds)
        .then(settle)
        .catch((error) => {
          // 書き込みは main が error center に残す。ここでは一覧を実態に戻すだけ。
          console.error("Failed to reorder repos.", error);
          settle();
        });
    },
    [showReposUntilSettled],
  );

  const handleReorderWorktrees = useCallback(
    (repoId: string, worktreePaths: string[]): void => {
      const settle = showReposUntilSettled((current) =>
        sortTaskWorktreesByPaths(current, repoId, worktreePaths),
      );
      // ドラッグ中に worktree が増減していた場合、並びは書かれない。どちらでも購読している一覧に戻す。
      invoke("worktrees:reorder", repoId, worktreePaths)
        .then(settle)
        .catch((error) => {
          // 書き込みの失敗は main が error center に残す。ここでは一覧を実態に戻すだけ。
          console.error("Failed to reorder worktrees.", error);
          settle();
        });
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
        .catch((error) => {
          console.error("Failed to remove worktree.", error);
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

  // 掴むのは repo のヘッダ行だけで、動くのは配下の worktree を含む repo group 全体。
  const reorder = useReorderDrag({
    itemIds: repos.map((repo) => repo.id),
    containerRef: listRef,
    onReorder: handleReorderRepos,
  });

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
      <div ref={listRef} className="repo-list" onClick={() => setOpenMenuWorktreeId(null)}>
        {repos.map((repo) => (
          <RepoGroup
            key={repo.id}
            repo={repo}
            listRef={listRef}
            repoReorder={reorder}
            selectedWorktreeId={selectedWorktreeId}
            removingWorktreeIds={removingWorktreeIds}
            openMenuWorktreeId={openMenuWorktreeId}
            setOpenMenuWorktreeId={setOpenMenuWorktreeId}
            onCreateWorktree={setCreationRepoPath}
            onSelectWorktree={onSelectWorktree}
            onRequestRemoveWorktree={setRemovalTargetId}
            onReorderWorktrees={handleReorderWorktrees}
          />
        ))}
      </div>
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
  // worktree の並び替えもサイドバー全体をスクロールするので、repo と同じコンテナで測る。
  listRef: RefObject<HTMLDivElement | null>;
  repoReorder: ReorderDrag;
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
  listRef,
  repoReorder,
  selectedWorktreeId,
  removingWorktreeIds,
  openMenuWorktreeId,
  setOpenMenuWorktreeId,
  onCreateWorktree,
  onSelectWorktree,
  onRequestRemoveWorktree,
  onReorderWorktrees,
}: RepoGroupProps) {
  // 並び替えは repo をまたがないので、掴めるのはこの repo の task worktree だけ。
  const worktreeReorder = useReorderDrag({
    itemIds: repo.taskWorktrees.map((worktree) => worktree.worktreePath),
    containerRef: listRef,
    onReorder: (worktreePaths) => onReorderWorktrees(repo.id, worktreePaths),
  });

  return (
    <div
      className={["repo-group", repoReorder.itemClassName(repo.id)].join(" ").trim()}
      style={repoReorder.itemStyle(repo.id)}
      data-reorder-id={repo.id}
    >
      <div
        className="repo-row"
        title={repo.repoPath}
        onPointerDown={(event) => repoReorder.onItemPointerDown(repo.id, event)}
      >
        <div className="repo-row-text">
          <span className="repo-name">{repo.repoPath.split("/").pop() || repo.repoPath}</span>
          <span className="repo-path">{repo.repoPath}</span>
        </div>
        <IconButton
          className="repo-row-new-btn"
          label="New worktree"
          onClick={() => onCreateWorktree(repo.repoPath)}
        >
          <Plus size={15} strokeWidth={2} aria-hidden="true" />
        </IconButton>
      </div>
      <div className="repo-task-worktrees">
        {[repo.mainWorktree, ...repo.taskWorktrees].map((worktree) => (
          <WorktreeCard
            key={worktree.worktreeId}
            worktree={worktree}
            selectedWorktreeId={selectedWorktreeId}
            isRemoving={removingWorktreeIds.has(worktree.worktreeId)}
            isMenuOpen={openMenuWorktreeId === worktree.worktreeId}
            // main worktree は常に先頭なので掴めず、落とす先にもならない。
            reorder={worktree.isMainWorktree === true ? null : worktreeReorder}
            onCloseMenu={() => setOpenMenuWorktreeId(null)}
            onToggleMenu={() => {
              setOpenMenuWorktreeId((prev) =>
                prev === worktree.worktreeId ? null : worktree.worktreeId,
              );
            }}
            onSelectWorktree={onSelectWorktree}
            onRequestRemoveWorktree={onRequestRemoveWorktree}
          />
        ))}
      </div>
    </div>
  );
}

interface WorktreeCardProps {
  worktree: WorktreeListItem;
  selectedWorktreeId: string | null;
  isRemoving: boolean;
  isMenuOpen: boolean;
  // 並び替えられないカード (main worktree) では null。
  reorder: ReorderDrag | null;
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
  reorder,
  onCloseMenu,
  onToggleMenu,
  onSelectWorktree,
  onRequestRemoveWorktree,
}: WorktreeCardProps) {
  // カードが受け取るのは worktree の骨組みだけで、session と PR は自分で取得・購読する。
  const { detail } = useWorktreeDetail(worktree.worktreeId);
  const pullRequest = useLive("worktrees:pullRequest", worktree.worktreeId).value ?? null;
  const primarySession = detail.primarySessions[0];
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
        "task-worktree-card",
        primarySession ? "has-primary" : "no-primary",
        isPrimarySessionActive ? "active" : "inactive",
        isSelected ? "selected" : "",
        isMenuOpen ? "action-open" : "",
        isRemoving ? "removing" : "",
        reorder?.itemClassName(worktree.worktreePath) ?? "",
      ].join(" ")}
      style={reorder?.itemStyle(worktree.worktreePath)}
      data-reorder-id={reorder ? worktree.worktreePath : undefined}
      title={worktree.worktreePath}
      role="button"
      aria-disabled={isRemoving}
      tabIndex={isRemoving ? -1 : 0}
      onPointerDown={(event) => reorder?.onItemPointerDown(worktree.worktreePath, event)}
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
    >
      {showOverflowMenu && (
        <IconButton
          className="task-worktree-overflow"
          label="More actions"
          onClick={(event) => {
            event.stopPropagation();
            onToggleMenu();
          }}
        >
          <MoreVertical size={15} strokeWidth={2} aria-hidden="true" />
        </IconButton>
      )}
      {isMenuOpen && (
        <WorktreeCardMenu
          onRemove={() => {
            onCloseMenu();
            onRequestRemoveWorktree(worktree.worktreeId);
          }}
          onClick={(event) => event.stopPropagation()}
        />
      )}
      <div className="task-worktree-summary">
        <span className="task-worktree-heading">
          <span className="task-worktree-name" title={worktreeLabelText(worktree)}>
            {renderWorktreeLabel(worktree)}
          </span>
          {worktree.isMainWorktree === true && worktree.headCommittedAt !== undefined && (
            <time
              className="task-worktree-head-time"
              dateTime={new Date(worktree.headCommittedAt).toISOString()}
            >
              {formatHeadCommittedAt(worktree.headCommittedAt)}
            </time>
          )}
          {pullRequest && <GitHubBadge item={pullRequest} />}
        </span>
        {isRemoving ? (
          <span className="task-worktree-removing">
            <LoaderCircle size={12} strokeWidth={2} aria-hidden="true" />
            Removing…
          </span>
        ) : primarySession ? (
          <PrimarySessionSummary primarySession={primarySession} />
        ) : (
          <span className="task-worktree-hint">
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
    <span className="task-worktree-session-row">
      <SessionProviderDot
        kind="primary"
        provider={primarySession.provider}
        state={primarySession.state}
        activityState={primarySession.activityState}
      />
      <span className="task-worktree-session-preview" title={preview}>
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
    <div className="task-worktree-menu" onClick={onClick}>
      <button
        type="button"
        className="task-worktree-menu-item danger"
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
        className="task-worktree-branch-icon"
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
