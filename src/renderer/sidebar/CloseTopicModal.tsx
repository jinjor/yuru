import { AlertTriangle, GitBranch } from "lucide-react";
import { useEffect, useState } from "react";
import type { TopicCloseTarget, TopicListItem } from "../../shared/topics";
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
    void invoke("topics:listCloseTargets", topic.topicId).then((result) => {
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
  const title = `Close "${topic.name}"`;
  const hasDirty = targets?.some((target) => target.dirty) ?? false;
  const worktreeNoun = targets?.length === 1 ? "worktree" : "worktrees";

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
              This closes the topic. No worktrees will be removed, and session history is kept.
            </p>
          ) : (
            <>
              <p className={styles.topicDialogText}>
                The following {worktreeNoun} created by sessions in this topic will be removed (
                <code>main</code>, external worktrees, and session history are kept).
              </p>
              <ul className={styles.closeTargetList} aria-label="Worktrees to remove">
                {targets.map((target) => (
                  <li key={target.worktreeId} className={styles.closeTarget}>
                    <span className={styles.closeTargetName}>
                      <GitBranch size={12} strokeWidth={2} aria-hidden="true" />
                      {target.label}
                    </span>
                    {target.dirty && <span className={styles.dirtyTag}>Uncommitted changes</span>}
                    <span className={styles.closeTargetPath} title={target.worktreePath}>
                      {target.worktreePath}
                    </span>
                  </li>
                ))}
              </ul>
              {hasDirty && (
                <div className={styles.topicDialogWarning} role="alert">
                  <AlertTriangle size={13} strokeWidth={2} aria-hidden="true" />
                  One or more worktrees have uncommitted changes.
                </div>
              )}
            </>
          )}
        </div>
        <div className={styles.topicDialogActions}>
          <Button onClick={onCancel}>Cancel</Button>
          <Button variant="danger" onClick={onConfirm} disabled={targets === null}>
            {targets && targets.length > 0
              ? `Close and remove ${targets.length} ${worktreeNoun}`
              : "Close"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
