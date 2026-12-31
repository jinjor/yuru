import type { Ref } from "react";
import { ChevronsDownUp, Folder, X } from "lucide-react";
import type { PreviewSelection } from "../../CodePanel";
import { Button } from "../../../lib/Button";
import { IconButton } from "../../../lib/IconButton";
import {
  isAbsolutePath,
  splitDirectoryPath,
  resolveAbsolutePath,
  resolveRootRelativePath,
} from "../../../lib/filePath";
import { type FileTreeHandle, FileTreeList } from "../FileTreeList";
import { invoke } from "../../../lib/ipc";
import styles from "./ExternalDirectoryTree.module.css";

interface ExternalDirectoryTreeProps {
  directoryPath: string;
  height: number;
  narrow: boolean;
  onClose: () => void;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  previewSelection: PreviewSelection | null;
  ref?: Ref<FileTreeHandle>;
  worktreeId: string;
}

export function ExternalDirectoryTree({
  directoryPath,
  height,
  narrow,
  onClose,
  onPreviewSelectionChange,
  previewSelection,
  ref,
  worktreeId,
}: ExternalDirectoryTreeProps) {
  const previewPath = previewSelection?.path ?? null;
  const { name, parent } = splitDirectoryPath(directoryPath);

  return (
    <FileTreeList
      renderHeader={({ collapseAll, status }) => (
        <div className={`${styles.externalTreeHeader}${narrow ? ` ${styles.narrow}` : ""}`}>
          <Folder className={styles.externalTreeIcon} size={14} />
          <span className={styles.externalTreeTitle} title={directoryPath}>
            <span className={styles.externalTreeName}>{name}</span>
            <span className={`${styles.externalTreeParent} ${styles.panelWideOnly}`}>{parent}</span>
          </span>
          <Button
            className={styles.panelActionButton}
            onClick={collapseAll}
            disabled={status !== "ready"}
            title="Collapse all directories"
          >
            <span className={styles.panelNarrowOnly}>
              <ChevronsDownUp size={14} />
            </span>
            <span className={styles.panelWideOnly}>Collapse all</span>
          </Button>
          <IconButton label="Close and show worktree files" onClick={onClose}>
            <X size={14} />
          </IconButton>
        </div>
      )}
      height={height}
      label={directoryPath}
      onRootMissing={onClose}
      ref={ref}
      rootPath={directoryPath}
      getRowOptions={(node) => {
        const absolutePath = resolveAbsolutePath(directoryPath, node.path);
        return {
          absolutePath,
          isSelected: previewPath === absolutePath,
          onContextMenu: (event) => {
            event.preventDefault();
            void invoke("worktreeFiles:showPathMenu", worktreeId, absolutePath);
          },
          onFileClick: () => onPreviewSelectionChange({ path: absolutePath }),
          pastePath: absolutePath,
        };
      }}
      selectedPath={
        previewPath && isAbsolutePath(previewPath)
          ? resolveRootRelativePath(directoryPath, previewPath)
          : null
      }
    />
  );
}
