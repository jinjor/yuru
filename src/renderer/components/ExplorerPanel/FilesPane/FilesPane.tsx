import { Activity, type Ref, useCallback, useImperativeHandle, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { GitPathState } from "../../../../shared/changes";
import { isExternalPath, type PreviewSelection } from "../../CodePanel";
import { resolveRootRelativePath } from "../../../lib/filePath";
import { ExternalDirectoryTree } from "../ExternalDirectoryTree";
import type { FileTreeHandle } from "../FileTreeList";
import { WorktreeFileTree } from "../WorktreeFileTree";

export interface FilesPaneHandle {
  showDirectory: (path: string) => void;
}

interface FilesPaneProps {
  changedPaths: readonly string[];
  gitPathStates: readonly GitPathState[];
  height: number;
  narrow: boolean;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  terminalDropPathPrefix: string;
  previewSelection: PreviewSelection | null;
  ref?: Ref<FilesPaneHandle>;
  worktreeId: string;
  worktreePath: string;
}

export function FilesPane({
  changedPaths,
  gitPathStates,
  height,
  narrow,
  onPreviewSelectionChange,
  terminalDropPathPrefix,
  previewSelection,
  ref,
  worktreeId,
  worktreePath,
}: FilesPaneProps) {
  const [externalDirectoryPath, setExternalDirectoryPath] = useState<string | null>(null);
  const worktreeTreeRef = useRef<FileTreeHandle>(null);
  const externalTreeRef = useRef<FileTreeHandle>(null);
  const closeExternalDirectory = useCallback((): void => {
    setExternalDirectoryPath(null);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      showDirectory(path: string): void {
        if (isExternalPath(path)) {
          const relativePath =
            externalDirectoryPath === null
              ? null
              : resolveRootRelativePath(externalDirectoryPath, path);
          if (relativePath === null) {
            setExternalDirectoryPath(path);
            return;
          }
          if (relativePath !== "") {
            if (!externalTreeRef.current) {
              throw new Error("External directory tree handle is missing while it is displayed");
            }
            externalTreeRef.current.revealDirectory(relativePath);
          }
          return;
        }
        flushSync(() => {
          setExternalDirectoryPath(null);
        });
        if (!worktreeTreeRef.current) {
          throw new Error(
            "Worktree file tree handle is missing after closing the external directory",
          );
        }
        worktreeTreeRef.current.revealDirectory(path);
      },
    }),
    [externalDirectoryPath],
  );

  return (
    <>
      <Activity mode={externalDirectoryPath === null ? "visible" : "hidden"}>
        <WorktreeFileTree
          changedPaths={changedPaths}
          gitPathStates={gitPathStates}
          height={height}
          narrow={narrow}
          onPreviewSelectionChange={onPreviewSelectionChange}
          terminalDropPathPrefix={terminalDropPathPrefix}
          previewSelection={previewSelection}
          ref={worktreeTreeRef}
          worktreeId={worktreeId}
          worktreePath={worktreePath}
        />
      </Activity>
      {externalDirectoryPath !== null && (
        <ExternalDirectoryTree
          key={externalDirectoryPath}
          directoryPath={externalDirectoryPath}
          height={height}
          narrow={narrow}
          onClose={closeExternalDirectory}
          onPreviewSelectionChange={onPreviewSelectionChange}
          previewSelection={previewSelection}
          ref={externalTreeRef}
          worktreeId={worktreeId}
        />
      )}
    </>
  );
}
