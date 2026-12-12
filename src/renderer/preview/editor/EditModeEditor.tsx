import { useEffect, useState } from "react";
import { resultDataOrNull } from "../../lib/result";
import { CodeEditor } from "./CodeEditor";
import { EmptyState } from "../../lib/EmptyState";
import { invoke } from "../../lib/ipc";

interface EditModeEditorProps {
  worktreeId: string;
  path: string;
}

interface EditorSeed {
  content: string;
  // ガターの基準 = index の内容 (unstaged diff の元側)。閲覧の scoped diff とは別物。
  base: string;
}

type LoadState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "binary" }
  | { status: "ready"; seed: EditorSeed };

// 編集は常に作業ツリーの実ファイルが対象。閲覧の diff (scope 依存) を seed に使わず、
// 作業ツリー内容と unstaged base をバックエンドから取り直す。
export function EditModeEditor({ worktreeId, path }: EditModeEditorProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;
    // Activity の再表示でも seed を取り直し、古い内容のエディタを再利用しない。
    // oxlint-disable-next-line react/set-state-in-effect
    setState({ status: "loading" });

    void invoke("preview:readDiffDocument", worktreeId, path, "unstaged").then((diffResult) => {
      if (cancelled) {
        return;
      }
      const diff = resultDataOrNull(diffResult);
      if (diff?.isBinary) {
        setState({ status: "binary" });
        return;
      }
      if (!diff || diff.currentContent === null) {
        setState({ status: "missing" });
        return;
      }
      setState({
        status: "ready",
        seed: { content: diff.currentContent, base: diff.originalContent ?? "" },
      });
    });

    return () => {
      cancelled = true;
    };
  }, [worktreeId, path]);

  if (state.status === "loading") {
    return <EmptyState>Loading…</EmptyState>;
  }

  if (state.status === "binary") {
    return <EmptyState>Binary files cannot be edited</EmptyState>;
  }

  if (state.status === "missing") {
    return <EmptyState>This file no longer exists in the worktree.</EmptyState>;
  }

  return (
    <CodeEditor
      path={path}
      originalContent={state.seed.base}
      initialContent={state.seed.content}
      onSave={(content) => {
        void invoke("worktreeFiles:write", worktreeId, path, content);
      }}
    />
  );
}
