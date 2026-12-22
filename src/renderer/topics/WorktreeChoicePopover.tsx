import { GitBranch, House } from "lucide-react";
import type { TopicWorktree } from "../../shared/topics";
import { Popover, type PopoverAnchor } from "../lib/Popover";
import styles from "./topics.module.css";

interface WorktreeChoicePopoverProps {
  anchor: PopoverAnchor;
  // 開くパス (repo のルート基準の相対パス)。
  path: string;
  // 選べる worktree。選んでいる worktree が先頭に来るよう、並べ替えて出す。
  worktrees: readonly TopicWorktree[];
  selectedWorktreeId: string;
  onChoose: (worktreeId: string) => void;
  onClose: () => void;
}

// ターミナルの裸の相対パスが topic の複数の worktree にあるとき、どれで開くかを選ばせる。
export function WorktreeChoicePopover({
  anchor,
  path,
  worktrees,
  selectedWorktreeId,
  onChoose,
  onClose,
}: WorktreeChoicePopoverProps) {
  const ordered = [
    ...worktrees.filter((worktree) => worktree.worktreeId === selectedWorktreeId),
    ...worktrees.filter((worktree) => worktree.worktreeId !== selectedWorktreeId),
  ];
  return (
    <Popover anchor={anchor} heading={`Open ${path} in worktree`} onClose={onClose}>
      <div role="menu" aria-label={`Open ${path} in worktree`}>
        {ordered.map((worktree) => (
          <button
            key={worktree.worktreeId}
            type="button"
            role="menuitem"
            className={styles.choiceItem}
            onClick={() => onChoose(worktree.worktreeId)}
          >
            <span className={styles.choiceItemName}>
              {worktree.isMain ? (
                <House size={12} strokeWidth={2} aria-hidden="true" />
              ) : (
                <GitBranch size={12} strokeWidth={2} aria-hidden="true" />
              )}
              {worktree.label}
            </span>
            {worktree.worktreeId === selectedWorktreeId && (
              <span className={styles.choiceItemMeta}>Current</span>
            )}
          </button>
        ))}
      </div>
    </Popover>
  );
}
