import { useEffect, useRef, useState } from "react";
import { Value } from "typebox/value";
import { BranchName, type CreateWorktreeError } from "../../shared/worktrees";
import type { UnexpectedError } from "../../shared/result";
import { generateDefaultBranch } from "./defaultBranch";
import { Button } from "../lib/Button";
import { Modal } from "../lib/Modal";
import { TextInput } from "../lib/TextInput";
import { invoke } from "../lib/ipc";
import styles from "./CreateWorktreeModal.module.css";

// worktree の作成方法。new-branch は HEAD から新しい branch を切り、
// from-origin は origin の同名 branch を取り込む。
type CreateWorktreeMode = "new-branch" | "from-origin";

interface CreateWorktreeModalProps {
  repoPath: string;
  onCancel: () => void;
  onCreated: (worktreeId: string) => void;
}

function formatCreateWorktreeError(error: CreateWorktreeError | UnexpectedError): string {
  switch (error.kind) {
    case "repo-not-registered":
      return `Repository "${error.repoPath}" is not registered in Yuru. Run \`yuru add <directory>\` first.`;
    case "worktree-exists":
      return `Worktree "${error.worktreeName}" already exists`;
    case "branch-exists":
      return `Branch "${error.branchName}" already exists`;
    case "git-failed":
    case "unexpected":
      return error.detail ?? error.message;
  }
}

// repo に task worktree を作るダイアログ。作れたら onCreated を呼ぶ。そのときには、作った
// worktree がもう一覧に載っている。作れなかった理由はダイアログの中に出す。
export function CreateWorktreeModal({ repoPath, onCancel, onCreated }: CreateWorktreeModalProps) {
  const [mode, setMode] = useState<CreateWorktreeMode>("new-branch");
  const [names, setNames] = useState<Record<CreateWorktreeMode, string>>(() => ({
    "new-branch": generateDefaultBranch(),
    "from-origin": "",
  }));
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 作っている途中で閉じたら、届いた結果は使わない。作ること自体は main で続く。
  const closedRef = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const name = names[mode];

  useEffect(() => {
    inputRef.current?.select();
  }, [mode]);

  const isValid = Value.Check(BranchName, name.trim());

  const handleSubmit = async (): Promise<void> => {
    const trimmed = name.trim();
    if (!trimmed || !isValid || creating) {
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const result =
        mode === "from-origin"
          ? await invoke("worktrees:createFromRemoteBranch", repoPath, trimmed)
          : await invoke("worktrees:create", repoPath, trimmed);
      if (closedRef.current) {
        return;
      }
      if (!result.ok) {
        setError(formatCreateWorktreeError(result.error));
        return;
      }
      onCreated(result.data.worktreeId);
    } finally {
      setCreating(false);
    }
  };

  const close = (): void => {
    closedRef.current = true;
    onCancel();
  };

  const switchMode = (nextMode: CreateWorktreeMode): void => {
    if (creating || nextMode === mode) {
      return;
    }
    setMode(nextMode);
    setError(null);
  };

  return (
    <Modal label="Create Worktree" onClose={close} topOffset={120}>
      <div className={styles.repoPicker}>
        <div className={styles.repoPickerHeader}>Create Worktree</div>
        <div className={styles.worktreeModeTabs} role="tablist">
          <button
            type="button"
            className={`${styles.worktreeModeTab}${mode === "new-branch" ? ` ${styles.active}` : ""}`}
            role="tab"
            aria-selected={mode === "new-branch"}
            onClick={() => switchMode("new-branch")}
          >
            New branch
          </button>
          <button
            type="button"
            className={`${styles.worktreeModeTab}${mode === "from-origin" ? ` ${styles.active}` : ""}`}
            role="tab"
            aria-selected={mode === "from-origin"}
            onClick={() => switchMode("from-origin")}
          >
            From origin
          </button>
        </div>
        <div className={styles.worktreeInputRow}>
          <TextInput
            ref={inputRef}
            value={name}
            label="Branch name"
            placeholder={mode === "from-origin" ? "branch name on origin" : undefined}
            disabled={creating}
            onChange={(value) => {
              setNames((prev) => ({ ...prev, [mode]: value }));
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                void handleSubmit();
              }
            }}
            autoFocus
          />
          <Button
            variant="primary"
            onClick={() => void handleSubmit()}
            disabled={!isValid || creating}
          >
            {creating ? "Creating…" : "Create"}
          </Button>
        </div>
        {mode === "from-origin" && (
          <div className={styles.worktreeModeHint}>
            Fetches this branch from origin and checks it out
          </div>
        )}
        {name.trim() && !isValid && (
          <div className={styles.worktreeError} role="alert">
            Letters, digits, dots, underscores, slashes, dashes only
          </div>
        )}
        {error && (
          <div className={styles.worktreeError} role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}
