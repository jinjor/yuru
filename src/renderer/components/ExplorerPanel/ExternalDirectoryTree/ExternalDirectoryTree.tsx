import type { Ref } from "react";
import { ChevronsDownUp, Folder, X } from "lucide-react";
import type { PreviewSelection } from "../../CodePanel";
import { Button } from "../../../lib/Button";
import { IconButton } from "../../../lib/IconButton";
import { isAbsolutePath, splitDirectoryPath, resolveRootRelativePath } from "../../../lib/filePath";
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
}

export function ExternalDirectoryTree({
  directoryPath,
  height,
  narrow,
  onClose,
  onPreviewSelectionChange,
  previewSelection,
  ref,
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
      getRowOptions={(node) => ({
        isSelected: previewPath === node.absolutePath,
        onContextMenu: (event) => {
          event.preventDefault();
          void invoke("filesystem:showPathMenu", node.absolutePath, null);
        },
        onFileClick: () => onPreviewSelectionChange({ path: node.absolutePath }),
        pastePath: node.absolutePath,
      })}
      selectedPath={
        previewPath && isAbsolutePath(previewPath)
          ? resolveRootRelativePath(directoryPath, previewPath)
          : null
      }
    />
  );
}
