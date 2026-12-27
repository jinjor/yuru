import { memo, useCallback, useRef, useState } from "react";
import { CodePanel } from "../preview/CodePanel";
import type { PreviewSelection } from "../preview/previewSelection";
import { FileSearch } from "../files/FileSearch";
import { ExplorerPanel, type ExplorerPanelHandle, type ExplorerTab } from "./ExplorerPanel";
import { findGitHubIssueOrPrLinks } from "./githubLinks";
import { MainTerminalPanel } from "./MainTerminalPanel";
import { invoke } from "../lib/ipc";
import type { PaneResize } from "./paneResize";
import { ViewColumns } from "./ViewColumns";

interface MainViewProps {
  repoId: string;
  worktreeId: string;
  worktreePath: string;
  githubRepoSlug: string | null;
  paneResize: PaneResize;
}

// repo の main の画面。repo のルートの素のターミナルと、ルートの Explorer を出す。
export const MainView = memo(function MainView({
  repoId,
  worktreeId,
  worktreePath,
  githubRepoSlug,
  paneResize,
}: MainViewProps) {
  const [previewSelection, setPreviewSelection] = useState<PreviewSelection | null>(null);
  const [explorerTab, setExplorerTab] = useState<ExplorerTab>("changes");
  const explorerPanelRef = useRef<ExplorerPanelHandle>(null);
  const closePreview = useCallback(() => setPreviewSelection(null), []);

  const handlePathLinkActivate = useCallback(
    async (targetPath: string, line: number | undefined): Promise<void> => {
      // worktree 内なら相対パス、外なら絶対パスが返る。ファイルはプレビューで、ディレクトリは Files で開ける。
      const result = await invoke("worktreeFiles:resolvePathLink", worktreeId, targetPath);
      const target = result.ok ? result.data : null;
      if (!target) {
        return;
      }
      if (target.kind === "directory") {
        // パスの解決を待つ間に別の画面へ移っていたら、この画面は隠れていて handle が外れている。
        explorerPanelRef.current?.showDirectory(target.path);
        return;
      }
      setPreviewSelection({ path: target.path, line });
    },
    [worktreeId],
  );

  const openExternalUrl = useCallback((url: string): void => {
    void invoke("externalUrl:open", url);
  }, []);

  const findExtraLinks = useCallback(
    (lineText: string) => findGitHubIssueOrPrLinks(lineText, githubRepoSlug),
    [githubRepoSlug],
  );

  return (
    <>
      <ViewColumns
        paneResize={paneResize}
        codePanel={
          previewSelection && (
            <CodePanel
              path={previewSelection.path}
              line={previewSelection.line}
              scope={previewSelection.scope}
              onClose={closePreview}
              worktreeId={worktreeId}
              worktreeLabel="main"
            />
          )
        }
        terminalPanel={
          <MainTerminalPanel
            repoId={repoId}
            onUrlActivate={openExternalUrl}
            onPathLinkActivate={(targetPath, line) => {
              void handlePathLinkActivate(targetPath, line);
            }}
            findExtraLinks={findExtraLinks}
          />
        }
        rightColumn={
          <ExplorerPanel
            activeTab={explorerTab}
            onActiveTabChange={setExplorerTab}
            onPreviewSelectionChange={setPreviewSelection}
            terminalDropPathPrefix=""
            previewSelection={previewSelection}
            ref={explorerPanelRef}
            worktreeId={worktreeId}
            worktreePath={worktreePath}
          />
        }
      />
      <FileSearch
        onSelectFile={(path) => setPreviewSelection({ path })}
        openedPath={previewSelection?.path ?? null}
        worktreeId={worktreeId}
      />
    </>
  );
});
