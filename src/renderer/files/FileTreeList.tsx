import {
  type MouseEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { FileTreeNode } from "../../shared/worktree-files";
import { EmptyState } from "../lib/EmptyState";
import { beginPastePathDrag, endPastePathDrag, setFileDownloadDrag } from "../lib/fileDrag";
import { useLive, type LiveState } from "../lib/useLive";
import styles from "./files.module.css";

// ツリーのルート自身のパス。ツリーの中のパスは、どれもルートからの相対パス。
const ROOT_DIRECTORY_PATH = "";

// ディレクトリ 1 段ぶんの購読状態。まだ届いていなければ loading、ディレクトリが無ければ value が null。
type DirectoryListing = LiveState<FileTreeNode[] | null>;

// loading: ルートを読み込み中 / empty: ルートが空 / ready: 行がある / missing: ルートのディレクトリが無い。
type DirectoryTreeStatus = "loading" | "empty" | "ready" | "missing";

function directoryTreeStatus(rootListing: DirectoryListing): DirectoryTreeStatus {
  // 再購読中も、すでに届いている行があれば残してスクロール位置とサブツリーを保つ。
  if (listedNodes(rootListing).length > 0) {
    return "ready";
  }
  if (rootListing.loading) {
    return "loading";
  }
  if (!rootListing.failed && rootListing.value === null) {
    return "missing";
  }
  return "empty";
}

// 読めなかったディレクトリは空として描く。失敗は main が Error ログに残している。
function listedNodes(listing: DirectoryListing): FileTreeNode[] {
  return listing.failed ? [] : (listing.value ?? []);
}

// "a/b/c" なら ["a", "a/b"]。
function ancestorPaths(path: string): string[] {
  const segments = path.split("/");
  const ancestors: string[] = [];
  for (let i = 1; i < segments.length; i++) {
    ancestors.push(segments.slice(0, i).join("/"));
  }
  return ancestors;
}

// 見せたい行。見せ終えるまで残る。同じパスでも新しい要求として見せ直すために、オブジェクトで持つ。
interface RevealRequest {
  kind: "file" | "directory";
  path: string;
}

// ツリーを表示しているコンポーネントへ、外から頼む操作。
export interface FileTreeHandle {
  // 親まで展開してディレクトリ自身も展開し、その行へスクロールする。path はツリーのルートからの相対パス。
  revealDirectory: (relativePath: string) => void;
}

// ヘッダが使う、ツリーの状態と操作。
interface FileTreeControls {
  status: DirectoryTreeStatus;
  collapseAll: () => void;
  // 開いているディレクトリを、paths を見せるのに要るものだけにする。
  expandOnlyToShow: (paths: readonly string[]) => void;
}

// 行ごとに、呼び出し側が決める部分。
interface FileTreeRowOptions {
  // 実体のパス。Finder などアプリの外へファイルをドロップしたときに、これをコピーさせる。
  absolutePath: string;
  // 読み上げ用の、行の状態の説明 (例: Ignored)。色分けで見せている状態を言葉でも伝える。
  ariaDescription?: string;
  isSelected: boolean;
  // 名前の色分けなど、呼び出し側が名前に足す見た目。
  nameClassName?: string;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  // ファイル行のクリック。ディレクトリ行のクリックは開閉になる。
  onFileClick: () => void;
  // ターミナルへドロップしたときに貼るパス。
  pastePath: string;
}

interface FileTreeListProps {
  // ツリーの上に出すヘッダ。ツリーの状態と開閉の操作を受け取って描く。
  header: (controls: FileTreeControls) => ReactNode;
  height: number;
  // ツリーの読み上げ用の名前。
  label: string;
  // ルートのディレクトリが無くなったときに呼ぶ。
  onRootMissing?: () => void;
  ref?: Ref<FileTreeHandle>;
  // ルートの絶対パス。ルートと開いたディレクトリは、ここからの相対パスで購読する。
  rootPath: string;
  rowOptions: (node: FileTreeNode) => FileTreeRowOptions;
  // 選ばれているファイルのルートからの相対パス。変わったら、親まで開いてその行を見せる。
  selectedPath: string | null;
}

// どの深さの行にも同じものを渡す。
interface FileTreeContext {
  expandedPaths: ReadonlySet<string>;
  revealRequest: RevealRequest | null;
  rootPath: string;
  rowOptions: (node: FileTreeNode) => FileTreeRowOptions;
  toggle: (path: string) => void;
  // 行を見せ終えた。行が描き直されても、同じ要求でもう一度見せない。
  finishReveal: (request: RevealRequest) => void;
}

// ディスク上のディレクトリ 1 つを、ツリーとして表示し続ける。renderer が持つのは、どのディレクトリを
// 開いているかと、どの行を見せたいかだけ。開いているディレクトリは、その行のコンポーネントが中身を
// 購読して子の行を描く。開いたパスのディレクトリが無くても、開いた印が残るだけで何も描かれない。
export function FileTreeList({
  header,
  height,
  label,
  onRootMissing,
  ref,
  rootPath,
  rowOptions,
  selectedPath,
}: FileTreeListProps) {
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [revealRequest, setRevealRequest] = useState<RevealRequest | null>(null);
  const [revealedSelectedPath, setRevealedSelectedPath] = useState<string | null>(null);
  const rootListing = useLive("worktreeFiles:directory", rootPath, ROOT_DIRECTORY_PATH);
  const status = directoryTreeStatus(rootListing);

  const reveal = (request: RevealRequest): void => {
    const openedPaths = ancestorPaths(request.path);
    if (request.kind === "directory") {
      openedPaths.push(request.path);
    }
    setExpandedPaths((prev) => new Set([...prev, ...openedPaths]));
    setRevealRequest(request);
  };

  if (selectedPath !== revealedSelectedPath) {
    setRevealedSelectedPath(selectedPath);
    if (selectedPath !== null) {
      reveal({ kind: "file", path: selectedPath });
    }
  }

  useImperativeHandle(ref, () => ({
    revealDirectory: (path) => {
      reveal({ kind: "directory", path });
    },
  }));

  useEffect(() => {
    if (status === "missing") {
      onRootMissing?.();
    }
  }, [onRootMissing, status]);

  const context: FileTreeContext = {
    expandedPaths,
    revealRequest,
    rootPath,
    rowOptions,
    toggle: (path) => {
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(path)) {
          next.delete(path);
        } else {
          next.add(path);
        }
        return next;
      });
    },
    finishReveal: (request) => {
      setRevealRequest((prev) => (prev === request ? null : prev));
    },
  };

  return (
    <>
      {header({
        status,
        collapseAll: () => {
          setExpandedPaths(new Set());
        },
        expandOnlyToShow: (paths) => {
          setExpandedPaths(new Set(paths.flatMap(ancestorPaths)));
        },
      })}
      <div className={styles.fileTree} role="tree" aria-label={label} style={{ height }}>
        {status === "loading" ? (
          <EmptyState>Loading files...</EmptyState>
        ) : status === "ready" ? (
          <FileTreeRows context={context} depth={0} nodes={listedNodes(rootListing)} />
        ) : (
          <EmptyState>No files</EmptyState>
        )}
      </div>
    </>
  );
}

interface FileTreeRowsProps {
  context: FileTreeContext;
  depth: number;
  nodes: readonly FileTreeNode[];
}

function FileTreeRows({ context, depth, nodes }: FileTreeRowsProps) {
  return (
    <>
      {nodes.map((node) =>
        node.kind === "directory" && context.expandedPaths.has(node.path) ? (
          <OpenDirectory key={node.id} context={context} depth={depth} node={node} />
        ) : (
          <FileTreeRow
            key={node.id}
            context={context}
            depth={depth}
            isLoading={false}
            isOpen={false}
            node={node}
          />
        ),
      )}
    </>
  );
}

interface OpenDirectoryProps {
  context: FileTreeContext;
  depth: number;
  node: FileTreeNode;
}

// 開いているディレクトリ。中身を購読し、自分の行の下に子の行を描く。閉じるか、親の中身から
// 消えると描かれなくなり、購読もやめる。
function OpenDirectory({ context, depth, node }: OpenDirectoryProps) {
  const listing = useLive("worktreeFiles:directory", context.rootPath, node.path);
  return (
    <>
      <FileTreeRow context={context} depth={depth} isLoading={listing.loading} isOpen node={node} />
      <FileTreeRows context={context} depth={depth + 1} nodes={listedNodes(listing)} />
    </>
  );
}

interface FileTreeRowProps {
  context: FileTreeContext;
  depth: number;
  isLoading: boolean;
  isOpen: boolean;
  node: FileTreeNode;
}

// ツリーの 1 行の見た目。インデント・開閉の矢印・名前を出し、ドラッグで運べるようにする。
function FileTreeRow({ context, depth, isLoading, isOpen, node }: FileTreeRowProps) {
  const { finishReveal, revealRequest, toggle } = context;
  const {
    absolutePath,
    ariaDescription,
    isSelected,
    nameClassName,
    onContextMenu,
    onFileClick,
    pastePath,
  } = context.rowOptions(node);
  const rowRef = useRef<HTMLDivElement>(null);
  const isDirectory = node.kind === "directory";

  // 見せたい行は、親の中身が届いてから現れる。現れたときに、行の側からスクロールする。
  useEffect(() => {
    if (!revealRequest || revealRequest.path !== node.path) {
      return;
    }
    // ディレクトリは展開した中身が続くので、行を上端に寄せる。
    rowRef.current?.scrollIntoView({
      block: revealRequest.kind === "directory" ? "start" : "nearest",
    });
    finishReveal(revealRequest);
  }, [finishReveal, node.path, revealRequest]);

  return (
    <div
      ref={rowRef}
      className={`${styles.fileTreeRow} ${isSelected ? styles.selected : ""}`}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={isSelected}
      aria-expanded={isDirectory ? isOpen : undefined}
      aria-description={ariaDescription}
      draggable
      onContextMenu={onContextMenu}
      onDragEnd={(event) => endPastePathDrag(event.currentTarget)}
      onDragStart={(event) => {
        beginPastePathDrag(event.dataTransfer, event.currentTarget, pastePath);
        if (!isDirectory) {
          setFileDownloadDrag(event.dataTransfer, absolutePath, node.name);
        }
      }}
      onClick={isDirectory ? () => toggle(node.path) : onFileClick}
      style={{ height: 28, paddingLeft: 12 + depth * 12 }}
    >
      <span className={`${styles.fileTreeCaret} ${isDirectory ? styles.directory : styles.file}`}>
        {isDirectory ? (
          isOpen ? (
            <ChevronDown size={15} strokeWidth={2.4} />
          ) : (
            <ChevronRight size={15} strokeWidth={2.4} />
          )
        ) : null}
      </span>
      <span
        className={`${styles.fileTreeName} ${isDirectory ? styles.directory : styles.file} ${nameClassName ?? ""}`}
      >
        {node.name}
        {isLoading && <span aria-hidden="true">...</span>}
      </span>
    </div>
  );
}
