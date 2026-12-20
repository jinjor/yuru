import { AlertTriangle, GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import type { TopicCloseTarget, TopicListItem } from "../../shared/workspace";
import { Button } from "../lib/Button";
import { Modal } from "../lib/Modal";
import { invoke } from "../lib/ipc";
import styles from "./topicModals.module.css";

interface CloseTopicModalProps {
  topic: TopicListItem;
  onCancel: () => void;
  onConfirm: () => void;
}

// topic を閉じる確認。topic の session が作った worktree (消えるもの) を並べ、未コミットの
// 変更があれば警告する。消える worktree が無ければ、一覧を出さずに閉じるかだけを聞く。
export function CloseTopicModal({ topic, onCancel, onConfirm }: CloseTopicModalProps) {
  const [targets, setTargets] = useState<TopicCloseTarget[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void invoke("workspace:listTopicCloseTargets", topic.topicId).then((result) => {
      if (cancelled) {
        return;
      }
      if (result.ok) {
        setTargets(result.data);
      } else {
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [topic.topicId]);
  const title = `「${topic.name}」を閉じる`;
  const hasDirty = targets?.some((target) => target.dirty) ?? false;

  return (
    <Modal label={title} onClose={onCancel} topOffset={120}>
      <div className={styles.topicDialog}>
        <div className={styles.topicDialogHeader}>{title}</div>
        <div className={styles.topicDialogBody}>
          {failed ? (
            <p className={styles.topicDialogText}>Failed to list the worktrees of this topic.</p>
          ) : targets === null ? (
            <p className={styles.topicDialogText}>Checking worktrees…</p>
          ) : targets.length === 0 ? (
            <p className={styles.topicDialogText}>
              この Topic を閉じます。削除する worktree はありません（セッション履歴は残ります）。
            </p>
          ) : (
            <>
              <p className={styles.topicDialogText}>
                この Topic 内のセッションが作成した以下の worktree を削除します（<code>main</code>{" "}
                や外で作られた worktree、セッション履歴は残ります）。
              </p>
              <ul className={styles.closeTargetList} aria-label="Worktrees to remove">
                {targets.map((target) => (
                  <li key={target.worktreeId} className={styles.closeTarget}>
                    <span className={styles.closeTargetName}>
                      <GitBranch size={12} strokeWidth={2} aria-hidden="true" />
                      {target.label}
                    </span>
                    {target.dirty && <span className={styles.dirtyTag}>未コミット変更</span>}
                    <span className={styles.closeTargetPath} title={target.worktreePath}>
                      {target.worktreePath}
                    </span>
                  </li>
                ))}
              </ul>
              {hasDirty && (
                <div className={styles.topicDialogWarning} role="alert">
                  <AlertTriangle size={13} strokeWidth={2} aria-hidden="true" />
                  未コミットの変更がある worktree が含まれています
                </div>
              )}
            </>
          )}
        </div>
        <div className={styles.topicDialogActions}>
          <Button onClick={onCancel}>キャンセル</Button>
          <Button variant="danger" onClick={onConfirm} disabled={targets === null}>
            {targets && targets.length > 0
              ? `閉じて ${targets.length} 件の worktree を削除`
              : "閉じる"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
