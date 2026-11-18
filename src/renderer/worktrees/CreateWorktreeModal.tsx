import { useEffect, useRef, useState } from "react";
import { Value } from "typebox/value";
import { BranchName } from "../../shared/worktrees";
import { generateDefaultBranch } from "./defaultBranch";
import { Button } from "../lib/Button";
import { Modal } from "../lib/Modal";
import { TextInput } from "../lib/TextInput";

// worktree の作成方法。new-branch は HEAD から新しい branch を切り、
// from-origin は origin の同名 branch を取り込む。
export type CreateWorktreeMode = "new-branch" | "from-origin";

interface CreateWorktreeModalProps {
  error: string | null;
  onCancel: () => void;
  onChange: () => void;
  onSubmit: (mode: CreateWorktreeMode, branchName: string) => Promise<void>;
}

export function CreateWorktreeModal({
  error,
  onCancel,
  onChange,
  onSubmit,
}: CreateWorktreeModalProps) {
  const [mode, setMode] = useState<CreateWorktreeMode>("new-branch");
  const [names, setNames] = useState<Record<CreateWorktreeMode, string>>(() => ({
    "new-branch": generateDefaultBranch(),
    "from-origin": "",
  }));
  const [creating, setCreating] = useState(false);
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
    try {
      await onSubmit(mode, trimmed);
    } finally {
      setCreating(false);
    }
  };

  const switchMode = (nextMode: CreateWorktreeMode): void => {
    if (creating || nextMode === mode) {
      return;
    }
    setMode(nextMode);
    onChange();
  };

  return (
    <Modal onClose={onCancel} topOffset={120}>
      <div className="repo-picker">
        <div className="repo-picker-header">Create Worktree</div>
        <div className="worktree-mode-tabs">
          <button
            type="button"
            className={`worktree-mode-tab${mode === "new-branch" ? " active" : ""}`}
            onClick={() => switchMode("new-branch")}
          >
            New branch
          </button>
          <button
            type="button"
            className={`worktree-mode-tab${mode === "from-origin" ? " active" : ""}`}
            onClick={() => switchMode("from-origin")}
          >
            From origin
          </button>
        </div>
        <div className="worktree-input-row">
          <TextInput
            ref={inputRef}
            value={name}
            placeholder={mode === "from-origin" ? "branch name on origin" : undefined}
            disabled={creating}
            onChange={(value) => {
              setNames((prev) => ({ ...prev, [mode]: value }));
              onChange();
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
          <div className="worktree-mode-hint">
            Fetches this branch from origin and checks it out
          </div>
        )}
        {name.trim() && !isValid && (
          <div className="worktree-error">
            Letters, digits, dots, underscores, slashes, dashes only
          </div>
        )}
        {error && <div className="worktree-error">{error}</div>}
      </div>
    </Modal>
  );
}
