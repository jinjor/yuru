import { memo, useCallback, useRef, useState } from "react";
import { CodePanel } from "../preview/CodePanel";
import type { PreviewSelection } from "../preview/previewSelection";
import { FileSearch } from "../files/FileSearch";
import type { TerminalLinkProvider } from "../terminal-runtimes/TerminalHost";
import { ExplorerPanel, type ExplorerPanelHandle, type ExplorerTab } from "./ExplorerPanel";
import { MainTerminalPanel } from "./MainTerminalPanel";
import { invoke } from "../lib/ipc";
import type { PaneResize } from "./paneResize";
import { provideTerminalLinks } from "./terminalLinkProvider";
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
      const result = await invoke("worktreeFiles:resolvePathTarget", worktreeId, targetPath);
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

  const provideLinks = useCallback<TerminalLinkProvider>(
    (buffer, cols, bufferLineNumber) =>
      provideTerminalLinks(buffer, cols, bufferLineNumber, {
        currentGitHubRepoSlug: githubRepoSlug,
        onUrlActivate: openExternalUrl,
        onPathLinkActivate: (targetPath, line) => {
          void handlePathLinkActivate(targetPath, line);
        },
      }),
    [githubRepoSlug, handlePathLinkActivate, openExternalUrl],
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
            onHyperlinkActivate={openExternalUrl}
            provideLinks={provideLinks}
          />
        }
        rightColumn={
          <ExplorerPanel
            activeTab={explorerTab}
            onActiveTabChange={setExplorerTab}
            onPreviewSelectionChange={setPreviewSelection}
            pastePathBase=""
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
