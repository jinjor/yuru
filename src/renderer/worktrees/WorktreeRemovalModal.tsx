import { AlertTriangle, GitBranch, Trash2 } from "lucide-react";
import { useState } from "react";
import type { WorktreeProcessInfo, WorktreeListItem } from "../../shared/worktrees";
import { worktreeLabelText } from "./worktreeLabel";
import { Button } from "../lib/Button";
import { Modal } from "../lib/Modal";
import { invoke } from "../lib/ipc";
import { useLive } from "../lib/useLive";
import styles from "./WorktreeRemovalModal.module.css";

interface WorktreeRemovalModalProps {
  worktree: WorktreeListItem;
  topOffset: number;
  onClose: () => void;
  onReady: (worktreeId: string, force: boolean) => void;
}

// 削除準備の確認ダイアログ。通常 (A) / open PR 警告付き (B) / force (C) を出し分ける。
// dirty / submodule、Yuru セッションの停止、残存プロセスの停止確認をこの中で完結させ、ready に
// なった時だけ閉じる。時間のかかる Git 削除は onReady 後にカード側で表示する。
export function WorktreeRemovalModal({
  worktree,
  topOffset,
  onClose,
  onReady,
}: WorktreeRemovalModalProps) {
  // open PR の警告を出すかはこの worktree の PR バッジで決まるので、カードと同じ経路で取る。
  const pullRequest = useLive("worktrees:pullRequest", worktree.worktreeId).value ?? null;
  const [forceReason, setForceReason] = useState<"dirty" | "submodule" | null>(null);
  const [blockingProcesses, setBlockingProcesses] = useState<WorktreeProcessInfo[] | null>(null);
  const [busy, setBusy] = useState(false);

  const prepareRemoval = async (
    force: boolean,
    processesToStop?: WorktreeProcessInfo[],
  ): Promise<void> => {
    setBusy(true);
    const result = await invoke(
      "worktrees:prepareRemoval",
      worktree.worktreeId,
      force,
      processesToStop?.map(({ pid, command }) => ({ pid, command })) ?? null,
    );
    setBusy(false);
    if (!result.ok) {
      return;
    }
    switch (result.data.status) {
      case "ready":
        onReady(worktree.worktreeId, force);
        return;
      case "dirty":
      case "submodule":
        setBlockingProcesses(null);
        setForceReason(result.data.status);
        return;
      case "process_alive":
        setBlockingProcesses(result.data.processes);
        return;
    }
  };

  const isForce = forceReason !== null;
  const title = isForce ? "Force remove worktree" : "Remove worktree";
  const hasOpenPullRequest = pullRequest?.state === "open" || pullRequest?.state === "draft";

  return (
    <Modal label={title} onClose={() => !busy && onClose()} topOffset={topOffset}>
      <div className={`${styles.removalDialog} ${blockingProcesses ? styles.processes : ""}`}>
        <div className={`${styles.removalDialogHead} ${isForce ? styles.danger : ""}`}>
          {isForce ? (
            <AlertTriangle size={16} strokeWidth={2} aria-hidden="true" />
          ) : (
            <Trash2 size={16} strokeWidth={2} aria-hidden="true" />
          )}
          {title}
        </div>
        <div className={styles.removalDialogBody}>
          <div className={styles.removalTarget}>
            <span className={styles.removalTargetName}>
              <GitBranch size={12} strokeWidth={2} aria-hidden="true" />
              {worktreeLabelText(worktree)}
            </span>
            <span className={styles.removalTargetDir} title={worktree.worktreePath}>
              {worktree.worktreePath}
            </span>
          </div>
          {blockingProcesses ? (
            <>
              <p className={`${styles.removalText} ${styles.removalProcessSummary}`}>
                <b>
                  {blockingProcesses.length} process{blockingProcesses.length === 1 ? "" : "es"}{" "}
                  {blockingProcesses.length === 1 ? "is" : "are"} still using this worktree.
                </b>{" "}
                {blockingProcesses.length === 1 ? "It" : "They"} must be stopped before the worktree
                can be removed.
              </p>
              <ul className={styles.removalProcessList}>
                {blockingProcesses.map((processInfo) => (
                  <li key={processInfo.pid} className={styles.removalProcessItem}>
                    <span className={styles.removalProcessMark} aria-hidden="true" />
                    <div className={styles.removalProcessContent}>
                      <code className={styles.removalProcessCommand}>{processInfo.command}</code>
                      <span className={styles.removalProcessMeta}>PID {processInfo.pid}</span>
                    </div>
                  </li>
                ))}
              </ul>
              <p className={styles.removalProcessCaution}>
                <AlertTriangle size={13} strokeWidth={2} aria-hidden="true" />
                Stopping {blockingProcesses.length === 1 ? "it" : "them"} may discard unsaved work.
              </p>
            </>
          ) : isForce ? (
            <>
              {forceReason === "dirty" ? (
                <>
                  <div className={`${styles.removalNote} ${styles.force}`} role="note">
                    This worktree has <b>uncommitted work</b>, so it can&apos;t be removed normally.
                    Forcing will throw it away.
                  </div>
                  <p className={styles.removalText}>
                    <b>Uncommitted changes and untracked files will be discarded.</b> The{" "}
                    <b>branch</b> and <b>session history</b> are kept.
                  </p>
                </>
              ) : (
                <>
                  <div className={`${styles.removalNote} ${styles.force}`} role="note">
                    This worktree has an <b>initialized submodule</b>, so Git requires force to
                    remove it.
                  </div>
                  <p className={styles.removalText}>
                    <b>The submodule checkout and any local changes in it will be discarded.</b> The{" "}
                    <b>branch</b> and <b>session history</b> are kept.
                  </p>
                </>
              )}
            </>
          ) : hasOpenPullRequest ? (
            <>
              <div className={`${styles.removalNote} ${styles.pr}`} role="note">
                This worktree has an <b>open pull request</b>. Removing it won&apos;t touch the PR
                or the branch — but you&apos;ll lose the link to this work in Yuru.
              </div>
              <p className={styles.removalText}>
                Removes the worktree and its list entry. The <b>PR</b>, <b>branch</b>, and{" "}
                <b>session history</b> are kept.
              </p>
            </>
          ) : (
            <p className={styles.removalText}>
              Removes the <b>worktree directory</b> and its entry from this list. The <b>branch</b>{" "}
              and <b>session history</b> are kept — you can resume them later.
            </p>
          )}
        </div>
        <div className={styles.removalFoot}>
          {blockingProcesses ? (
            <>
              <Button onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                variant="danger"
                onClick={() => void prepareRemoval(isForce, blockingProcesses)}
                disabled={busy}
              >
                {blockingProcesses.length === 1 ? "Stop" : "Stop all"}
                {isForce ? " and force remove" : " and remove"}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button variant="danger" onClick={() => void prepareRemoval(isForce)} disabled={busy}>
                {isForce ? "Force remove" : hasOpenPullRequest ? "Remove anyway" : "Remove"}
              </Button>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
