import type { Ref } from "react";
import { ChevronsDownUp, FolderGit2 } from "lucide-react";
import type { GitPathState } from "../../../../shared/changes";
import { isTestFile } from "../testFile";
import { isExternalPath, type PreviewSelection } from "../../CodePanel";
import {
  buildIgnoredPathSet,
  buildTreeStatusMap,
  isIgnoredPath,
  getTreeStatus,
  type TreeStatus,
} from "./gitStatus";
import { Button } from "../../../lib/Button";
import { resolveAbsolutePath } from "../../../lib/filePath";
import { type FileTreeHandle, FileTreeList } from "./FileTreeList";
import { invoke } from "../../../lib/ipc";
import styles from "./files.module.css";

const TREE_STATUS_CLASSES: Record<TreeStatus, string> = {
  modified: styles.modified,
  added: styles.added,
  conflicted: styles.conflicted,
};

interface WorktreeFileTreeProps {
  changedPaths: readonly string[];
  gitPathStates: readonly GitPathState[];
  height: number;
  narrow: boolean;
  onPreviewSelectionChange: (selection: PreviewSelection | null) => void;
  terminalDropPathPrefix: string;
  previewSelection: PreviewSelection | null;
  ref?: Ref<FileTreeHandle>;
  worktreeId: string;
  worktreePath: string;
}

export function WorktreeFileTree({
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
}: WorktreeFileTreeProps) {
  const previewPath = previewSelection?.path ?? null;
  const treeStatusByPath = buildTreeStatusMap(gitPathStates);
  const treeIgnoredPaths = buildIgnoredPathSet(gitPathStates);

  return (
    <FileTreeList
      renderHeader={({ collapseAll, expandOnlyToShow, status }) => (
        <div className={`${styles.panelSubactions}${narrow ? ` ${styles.narrow}` : ""}`}>
          <span className={`${styles.panelSubactionsLabel} ${styles.panelWideOnly}`}>Files</span>
          <div className={styles.panelHeaderActions}>
            <Button
              className={styles.panelActionButton}
              onClick={() => {
                expandOnlyToShow(changedPaths);
              }}
              disabled={changedPaths.length === 0}
              title="Expand only the directories that contain changed files"
            >
              <span className={styles.panelNarrowOnly}>
                <FolderGit2 size={14} />
              </span>
              <span className={styles.panelWideOnly}>Changed dirs</span>
            </Button>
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
          </div>
        </div>
      )}
      height={height}
      label="Files"
      ref={ref}
      rootPath={worktreePath}
      getRowOptions={(node) => {
        const status = getTreeStatus(treeStatusByPath.get(node.path));
        const isIgnored = isIgnoredPath(node.path, treeIgnoredPaths);
        return {
          absolutePath: resolveAbsolutePath(worktreePath, node.path),
          ariaDescription: isIgnored ? "Ignored" : undefined,
          isSelected: previewPath === node.path,
          nameClassName: `${status ? TREE_STATUS_CLASSES[status] : ""} ${isIgnored ? styles.ignored : ""} ${isTestFile(node.path) ? styles.testFile : ""}`,
          onContextMenu: (event) => {
            event.preventDefault();
            void invoke("worktreeFiles:showPathMenu", worktreeId, node.path);
          },
          onFileClick: () => onPreviewSelectionChange({ path: node.path }),
          pastePath: terminalDropPathPrefix + node.path,
        };
      }}
      selectedPath={previewPath && !isExternalPath(previewPath) ? previewPath : null}
    />
  );
}
