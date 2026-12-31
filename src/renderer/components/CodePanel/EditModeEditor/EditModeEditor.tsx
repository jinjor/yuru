import { useEffect, useState } from "react";
import { getResultDataOrNull } from "../../../lib/result";
import { CodeEditor } from "../CodeEditor";
import { EmptyState } from "../../../lib/EmptyState";
import { invoke } from "../../../lib/ipc";

interface EditModeEditorProps {
  worktreeId: string;
  path: string;
}

interface EditorSeed {
  content: string;
  base: string;
}

type LoadState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "binary" }
  | { status: "ready"; seed: EditorSeed };

export function EditModeEditor({ worktreeId, path }: EditModeEditorProps) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let cancelled = false;

    void invoke("preview:readDiffDocument", worktreeId, path, "unstaged").then((diffResult) => {
      if (cancelled) {
        return;
      }
      const diff = getResultDataOrNull(diffResult);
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
      setState({ status: "loading" });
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
