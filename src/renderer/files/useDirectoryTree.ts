import { useCallback, useEffect, useRef, useState } from "react";
import type { FileTreeNode } from "../../shared/worktree-files";
import {
  applyDirectoryListing,
  buildWatchTargets,
  buildVisibleTreeRows,
  collectAncestorDirectories,
  collectDirectoryPaths,
  normalizeExpandedDirectories,
  removeDirectorySubtrees,
  ROOT_DIRECTORY_PATH,
  type VisibleTreeRow,
} from "./fileTree";
import type { Result } from "../../shared/result";
import { invoke, watch, type LiveWatch } from "../lib/ipc";

// loading: ルートを読み込み中 / empty: ルートが空 / ready: 行がある / missing: ルートのディレクトリが無い。
type DirectoryTreeStatus = "loading" | "empty" | "ready" | "missing";

// reveal で見せた行。同じパスの再表示でも、新しい要求としてスクロールさせるためにオブジェクトで持つ。
export interface DirectoryTreeRevealRequest {
  kind: "file" | "directory";
  path: string;
}

// ディスク上のディレクトリ 1 つを、ツリーとして表示し続けるための状態。
// 中身はディレクトリを開いたときに 1 段ずつ読む。ルートと開いているディレクトリは購読し、
// 中身が変わると main が送り直す。
// パスはすべてルートからの相対パス (ルート自身は "")。
export interface DirectoryTree {
  rows: VisibleTreeRow[];
  status: DirectoryTreeStatus;
  loadingDirectories: ReadonlySet<string>;
  revealRequest: DirectoryTreeRevealRequest | null;
  toggleDirectory: (path: string) => void;
  collapseAll: () => void;
  // 開いているディレクトリを、paths を見せるのに要るものだけにする。
  expandOnlyToShow: (paths: string[]) => Promise<void>;
  // 親まで開き、ディレクトリならそれ自身も開いて、その行を見せる。
  reveal: (path: string) => void;
}

// ディスクから読んだツリーと、その読み込みの状態。
interface LoadedTree {
  loadedDirectories: Set<string>;
  loadingDirectories: Set<string>;
  treeData: FileTreeNode[];
  isRootMissing: boolean;
}

// ディレクトリ 1 つの購読。中身が変わると main が送り直す。
interface DirectoryWatch {
  liveWatch: LiveWatch;
  // 最初の中身が届いたら解決する。
  loaded: Promise<void>;
  received: boolean;
}

function createEmptyLoadedTree(): LoadedTree {
  return {
    loadedDirectories: new Set(),
    loadingDirectories: new Set(),
    treeData: [],
    isRootMissing: false,
  };
}

function toStatus({
  isRootMissing,
  loadingDirectories,
  treeData,
}: LoadedTree): DirectoryTreeStatus {
  if (isRootMissing) {
    return "missing";
  }
  if (treeData.length > 0) {
    return "ready";
  }
  return loadingDirectories.has(ROOT_DIRECTORY_PATH) ? "loading" : "empty";
}

// rootPath (ルートの絶対パス) は表示している間変わらない前提。
// selectedPath (ルートからの相対パス、ツリーに無ければ null) が変わったら、その行を見せる。
export function useDirectoryTree(rootPath: string, selectedPath: string | null): DirectoryTree {
  const [expandedDirectories, setExpandedDirectories] = useState<Set<string>>(() => new Set());
  const expandedDirectoriesRef = useRef(expandedDirectories);
  const [loadedTree, setLoadedTree] = useState<LoadedTree>(() => createEmptyLoadedTree());
  const loadedTreeRef = useRef<LoadedTree>(loadedTree);
  const watchesRef = useRef<Map<string, DirectoryWatch>>(new Map());
  // reveal などが読んでいる途中のディレクトリ。開いていなくても、読み終えるまで購読を続ける。
  const pinnedDirectoriesRef = useRef<Map<string, number>>(new Map());
  const lastRevealedPathRef = useRef<string | null>(null);
  const revealControllerRef = useRef<AbortController | null>(null);
  const [revealRequest, setRevealRequest] = useState<DirectoryTreeRevealRequest | null>(null);

  const commitLoadedTree = useCallback((nextLoadedTree: LoadedTree): void => {
    loadedTreeRef.current = nextLoadedTree;
    setLoadedTree(nextLoadedTree);
  }, []);

  const commitExpandedDirectories = useCallback((nextExpandedDirectories: Set<string>): void => {
    expandedDirectoriesRef.current = nextExpandedDirectories;
    setExpandedDirectories(nextExpandedDirectories);
  }, []);

  const setDirectoryLoading = useCallback(
    (relativePath: string, isLoading: boolean): void => {
      const prevLoadedTree = loadedTreeRef.current;
      if (prevLoadedTree.loadingDirectories.has(relativePath) === isLoading) {
        return;
      }
      const loadingDirectories = new Set(prevLoadedTree.loadingDirectories);
      if (isLoading) {
        loadingDirectories.add(relativePath);
      } else {
        loadingDirectories.delete(relativePath);
      }
      commitLoadedTree({ ...prevLoadedTree, loadingDirectories });
    },
    [commitLoadedTree],
  );

  const applyTreeUpdate = useCallback(
    (relativePath: string, nextNodes: FileTreeNode[]): void => {
      const prevLoadedTree = loadedTreeRef.current;
      const update = applyDirectoryListing(prevLoadedTree.treeData, relativePath, nextNodes);
      if (!update) {
        return;
      }
      commitLoadedTree({
        ...prevLoadedTree,
        treeData: update.treeData,
        loadedDirectories: removeDirectorySubtrees(
          new Set(prevLoadedTree.loadedDirectories).add(relativePath),
          update.removedDirectoryPaths,
        ),
        isRootMissing: relativePath === ROOT_DIRECTORY_PATH ? false : prevLoadedTree.isRootMissing,
      });

      if (update.removedDirectoryPaths.length > 0) {
        commitExpandedDirectories(
          removeDirectorySubtrees(expandedDirectoriesRef.current, update.removedDirectoryPaths),
        );
      }
    },
    [commitExpandedDirectories, commitLoadedTree],
  );

  const applyListing = useCallback(
    (relativePath: string, result: Result<FileTreeNode[] | null>): void => {
      // 失敗は main が Error ログに記録済みなので、表示は前のままにする。
      if (!result.ok) {
        return;
      }
      if (result.data) {
        applyTreeUpdate(relativePath, result.data);
        return;
      }
      // 開いていたサブディレクトリが消えた場合は、親を読み直したときにツリーから外れる。
      if (relativePath === ROOT_DIRECTORY_PATH) {
        commitLoadedTree({ ...loadedTreeRef.current, isRootMissing: true });
      }
    },
    [applyTreeUpdate, commitLoadedTree],
  );

  const openWatch = useCallback(
    (relativePath: string): DirectoryWatch => {
      const existing = watchesRef.current.get(relativePath);
      if (existing) {
        return existing;
      }
      // まだ読んだことのないディレクトリだけ、読み込み中として見せる。
      if (!loadedTreeRef.current.loadedDirectories.has(relativePath)) {
        setDirectoryLoading(relativePath, true);
      }
      let resolveLoaded = (): void => {};
      const loaded = new Promise<void>((resolve) => {
        resolveLoaded = resolve;
      });
      const directoryWatch: DirectoryWatch = {
        liveWatch: watch("worktreeFiles:directory", [rootPath, relativePath], (result) => {
          directoryWatch.received = true;
          setDirectoryLoading(relativePath, false);
          applyListing(relativePath, result);
          resolveLoaded();
        }),
        loaded,
        received: false,
      };
      watchesRef.current.set(relativePath, directoryWatch);
      return directoryWatch;
    },
    [applyListing, rootPath, setDirectoryLoading],
  );

  const closeWatch = useCallback(
    (relativePath: string): void => {
      watchesRef.current.get(relativePath)?.liveWatch.stop();
      watchesRef.current.delete(relativePath);
      setDirectoryLoading(relativePath, false);
    },
    [setDirectoryLoading],
  );

  // 購読するのは、ルートと開いているディレクトリと、読んでいる途中のディレクトリ。
  const closeUnwatchedDirectories = useCallback((): void => {
    const targets = new Set(buildWatchTargets(expandedDirectoriesRef.current));
    for (const relativePath of Array.from(watchesRef.current.keys())) {
      if (!targets.has(relativePath) && !pinnedDirectoriesRef.current.has(relativePath)) {
        closeWatch(relativePath);
      }
    }
  }, [closeWatch]);

  // relativePath を読み終えるまで待つ。fresh なら、読んだことがあっても今の中身を読み直す。
  // 読んでいる間は開いていなくても購読を続け、unpin で放す。
  const readDirectory = useCallback(
    async (relativePath: string, fresh: boolean): Promise<void> => {
      const pinned = pinnedDirectoriesRef.current;
      pinned.set(relativePath, (pinned.get(relativePath) ?? 0) + 1);
      const directoryWatch = openWatch(relativePath);
      // まだ最初の中身が届いていなければ、それが今の中身。届いていれば、ファイルの監視の
      // 知らせを待たずに今の中身を 1 回読む。作られたばかりのファイルも見せられる。
      if (fresh && directoryWatch.received) {
        applyListing(
          relativePath,
          await invoke("worktreeFiles:listDirectory", rootPath, relativePath),
        );
        return;
      }
      await directoryWatch.loaded;
    },
    [applyListing, openWatch, rootPath],
  );

  const unpinDirectories = useCallback(
    (relativePaths: readonly string[]): void => {
      const pinned = pinnedDirectoriesRef.current;
      for (const relativePath of relativePaths) {
        const count = (pinned.get(relativePath) ?? 0) - 1;
        if (count > 0) {
          pinned.set(relativePath, count);
        } else {
          pinned.delete(relativePath);
        }
      }
      closeUnwatchedDirectories();
    },
    [closeUnwatchedDirectories],
  );

  const toggleDirectory = (relativePath: string): void => {
    const nextExpandedDirectories = new Set(expandedDirectories);
    if (expandedDirectories.has(relativePath)) {
      nextExpandedDirectories.delete(relativePath);
    } else {
      nextExpandedDirectories.add(relativePath);
    }
    commitExpandedDirectories(nextExpandedDirectories);
  };

  const expandOnlyToShow = async (paths: string[]): Promise<void> => {
    const directoryPaths = collectAncestorDirectories(paths);
    const readPaths: string[] = [];
    try {
      for (const directoryPath of [ROOT_DIRECTORY_PATH, ...directoryPaths]) {
        readPaths.push(directoryPath);
        await readDirectory(directoryPath, false);
      }
      commitExpandedDirectories(
        normalizeExpandedDirectories(directoryPaths, loadedTreeRef.current.treeData),
      );
    } finally {
      unpinDirectories(readPaths);
    }
  };

  const collapseAll = (): void => {
    commitExpandedDirectories(new Set());
  };

  // 親から順に読み直して展開し、スクロールを頼む。中断されたら false。
  const revealPath = useCallback(
    async (relativePath: string, signal: AbortSignal): Promise<boolean> => {
      const directoryPaths = collectAncestorDirectories([relativePath]);
      const readPaths: string[] = [];
      const read = async (directoryPath: string): Promise<void> => {
        readPaths.push(directoryPath);
        await readDirectory(directoryPath, true);
      };
      try {
        await read(ROOT_DIRECTORY_PATH);
        for (const directoryPath of directoryPaths) {
          if (signal.aborted) {
            return false;
          }
          if (!collectDirectoryPaths(loadedTreeRef.current.treeData).has(directoryPath)) {
            return true;
          }
          await read(directoryPath);
        }

        if (signal.aborted) {
          return false;
        }
        // ツリー上でディレクトリなら、自身も読み込んで展開し、中身を見せる。
        const isDirectory = collectDirectoryPaths(loadedTreeRef.current.treeData).has(relativePath);
        if (isDirectory) {
          await read(relativePath);
          if (signal.aborted) {
            return false;
          }
          directoryPaths.push(relativePath);
        }
        const nextExpandedDirectories = new Set(expandedDirectoriesRef.current);
        let didExpandDirectory = false;
        for (const directoryPath of normalizeExpandedDirectories(
          directoryPaths,
          loadedTreeRef.current.treeData,
        )) {
          if (!nextExpandedDirectories.has(directoryPath)) {
            nextExpandedDirectories.add(directoryPath);
            didExpandDirectory = true;
          }
        }
        if (didExpandDirectory) {
          commitExpandedDirectories(nextExpandedDirectories);
        }
        setRevealRequest({ kind: isDirectory ? "directory" : "file", path: relativePath });
        return true;
      } finally {
        unpinDirectories(readPaths);
      }
    },
    [commitExpandedDirectories, readDirectory, unpinDirectories],
  );

  const reveal = useCallback(
    (relativePath: string): void => {
      revealControllerRef.current?.abort();
      const controller = new AbortController();
      revealControllerRef.current = controller;
      void revealPath(relativePath, controller.signal);
    },
    [revealPath],
  );

  // ルートと開いているディレクトリを購読する。隠れていた画面に戻ったときは購読し直すので、
  // 今の中身が届く。
  const watchTargetsKey = JSON.stringify(buildWatchTargets(expandedDirectories));
  useEffect(() => {
    closeUnwatchedDirectories();
    for (const relativePath of JSON.parse(watchTargetsKey) as string[]) {
      openWatch(relativePath);
    }
  }, [closeUnwatchedDirectories, openWatch, watchTargetsKey]);

  // 隠れる・消えるときは、このルートの購読をすべてやめる。
  useEffect(() => {
    const watches = watchesRef.current;
    return () => {
      for (const relativePath of Array.from(watches.keys())) {
        closeWatch(relativePath);
      }
    };
  }, [closeWatch]);

  useEffect(() => {
    if (!selectedPath) {
      lastRevealedPathRef.current = null;
      return;
    }
    if (lastRevealedPathRef.current === selectedPath) {
      return;
    }

    const controller = new AbortController();
    void revealPath(selectedPath, controller.signal).then((completed) => {
      if (completed) {
        lastRevealedPathRef.current = selectedPath;
      }
    });
    return () => {
      controller.abort();
    };
  }, [revealPath, selectedPath]);

  return {
    rows: buildVisibleTreeRows(loadedTree.treeData, expandedDirectories),
    status: toStatus(loadedTree),
    loadingDirectories: loadedTree.loadingDirectories,
    revealRequest,
    toggleDirectory,
    collapseAll,
    expandOnlyToShow,
    reveal,
  };
}
