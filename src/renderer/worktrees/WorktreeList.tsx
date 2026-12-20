import { GitBranch, House, LoaderCircle, MoreVertical, Trash2 } from "lucide-react";
import { type KeyboardEvent, useCallback, useState } from "react";
import type { TopicWorktree } from "../../shared/workspace";
import { GitHubBadge } from "../github/GitHubBadge";
import { IconButton } from "../lib/IconButton";
import { Popover, type PopoverAnchor } from "../lib/Popover";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import { WorktreeRemovalModal } from "./WorktreeRemovalModal";
import styles from "./worktrees.module.css";

interface WorktreeListProps {
  // まだ届いていなければ undefined。
  worktrees: TopicWorktree[] | undefined;
  selectedWorktreeId: string;
  // PR のバッジを開いたときに Bookmarks へ足す topic。
  topicId: string;
  onSelectWorktree: (worktreeId: string) => void;
}

// 右ペインの上の、topic に紐づく worktree の一覧。選んだ worktree の Explorer とコードを出す。
// main 以外は ⋮ から削除できる。
export function WorktreeList({
  worktrees,
  selectedWorktreeId,
  topicId,
  onSelectWorktree,
}: WorktreeListProps) {
  const [menu, setMenu] = useState<{ worktree: TopicWorktree; anchor: PopoverAnchor } | null>(null);
  const [removalTarget, setRemovalTarget] = useState<TopicWorktree | null>(null);
  const [removingWorktreeIds, setRemovingWorktreeIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const closeMenu = useCallback(() => setMenu(null), []);

  const handleRemovalReady = (worktreeId: string, force: boolean): void => {
    setRemovalTarget(null);
    setRemovingWorktreeIds((prev) => new Set(prev).add(worktreeId));
    // 返事が届いた時点で、消えた worktree を含まない一覧がもう届いている。
    void invoke("worktrees:executeRemoval", worktreeId, force).finally(() => {
      setRemovingWorktreeIds((prev) => {
        const next = new Set(prev);
        next.delete(worktreeId);
        return next;
      });
    });
  };

  return (
    <div className={styles.worktreeList}>
      <div className={styles.worktreeListHeader}>
        <h2>Worktrees</h2>
        {worktrees && (
          <span className={styles.worktreeListCount} aria-label={`${worktrees.length} worktrees`}>
            {worktrees.length}
          </span>
        )}
      </div>
      <div className={styles.worktreeListRows} role="listbox" aria-label="Worktrees">
        {worktrees?.map((worktree) => (
          <WorktreeRow
            key={worktree.worktreeId}
            worktree={worktree}
            selected={worktree.worktreeId === selectedWorktreeId}
            removing={removingWorktreeIds.has(worktree.worktreeId)}
            topicId={topicId}
            onSelect={() => onSelectWorktree(worktree.worktreeId)}
            onOpenMenu={(anchor) => setMenu({ worktree, anchor })}
          />
        ))}
      </div>
      {menu && (
        <Popover anchor={menu.anchor} heading={menu.worktree.label} onClose={closeMenu}>
          <div role="menu" aria-label={menu.worktree.label}>
            <button
              type="button"
              className={`${styles.worktreeMenuItem} ${styles.danger}`}
              role="menuitem"
              onClick={() => {
                setMenu(null);
                setRemovalTarget(menu.worktree);
              }}
            >
              <Trash2 size={14} strokeWidth={2} aria-hidden="true" />
              Remove worktree…
            </button>
          </div>
        </Popover>
      )}
      {removalTarget && (
        <WorktreeRemovalModal
          worktree={removalTarget}
          topOffset={120}
          onClose={() => setRemovalTarget(null)}
          onReady={handleRemovalReady}
        />
      )}
    </div>
  );
}

interface WorktreeRowProps {
  worktree: TopicWorktree;
  selected: boolean;
  removing: boolean;
  topicId: string;
  onSelect: () => void;
  onOpenMenu: (anchor: PopoverAnchor) => void;
}

function WorktreeRow({
  worktree,
  selected,
  removing,
  topicId,
  onSelect,
  onOpenMenu,
}: WorktreeRowProps) {
  const pullRequest = useLive("worktrees:pullRequest", worktree.worktreeId).value ?? null;
  const select = (): void => {
    if (!removing) {
      onSelect();
    }
  };
  return (
    <div
      className={`${styles.worktreeRow} ${selected ? styles.selected : ""} ${removing ? styles.removing : ""}`}
      role="option"
      aria-label={worktree.label}
      aria-selected={selected}
      aria-disabled={removing}
      tabIndex={removing ? -1 : 0}
      title={[worktree.branch, worktree.worktreePath].filter(Boolean).join("\n")}
      onClick={select}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          select();
        }
      }}
    >
      {worktree.isMain ? (
        <House className={styles.worktreeRowIcon} size={12} strokeWidth={2} aria-hidden="true" />
      ) : (
        <GitBranch
          className={styles.worktreeRowIcon}
          size={12}
          strokeWidth={2}
          aria-hidden="true"
        />
      )}
      <span className={styles.worktreeRowName}>
        {worktree.otherRepoName !== null && (
          <span className={styles.worktreeRowRepoPrefix}>{worktree.otherRepoName}/</span>
        )}
        {worktree.name}
      </span>
      {removing ? (
        <span className={styles.worktreeRowRemoving}>
          <LoaderCircle size={12} strokeWidth={2} aria-hidden="true" />
          Removing…
        </span>
      ) : (
        pullRequest && (
          <GitHubBadge
            item={pullRequest}
            onClick={(event) => {
              event.stopPropagation();
              void invoke("bookmarks:add", topicId, pullRequest.url);
              void invoke("externalUrl:open", pullRequest.url);
            }}
          />
        )
      )}
      {!worktree.isMain && !removing && (
        <span className={styles.worktreeRowActions}>
          <IconButton
            label="More actions"
            size="sm"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenMenu({ x: rect.right, y: rect.bottom + 4, align: "end" });
            }}
          >
            <MoreVertical size={13} strokeWidth={2} aria-hidden="true" />
          </IconButton>
        </span>
      )}
    </div>
  );
}
