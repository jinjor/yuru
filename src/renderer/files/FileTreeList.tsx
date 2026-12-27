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

const ROOT_DIRECTORY_PATH = "";

type DirectoryListing = LiveState<FileTreeNode[] | null>;

type DirectoryTreeStatus = "loading" | "empty" | "ready" | "missing";

function directoryTreeStatus(rootListing: DirectoryListing): DirectoryTreeStatus {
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

function listedNodes(listing: DirectoryListing): FileTreeNode[] {
  return listing.failed ? [] : (listing.value ?? []);
}

function ancestorPaths(path: string): string[] {
  const segments = path.split("/");
  const ancestors: string[] = [];
  for (let i = 1; i < segments.length; i++) {
    ancestors.push(segments.slice(0, i).join("/"));
  }
  return ancestors;
}

interface RevealRequest {
  kind: "file" | "directory";
  path: string;
}

export interface FileTreeHandle {
  revealDirectory: (relativePath: string) => void;
}

interface FileTreeControls {
  status: DirectoryTreeStatus;
  collapseAll: () => void;
  expandOnlyToShow: (paths: readonly string[]) => void;
}

interface FileTreeRowOptions {
  absolutePath: string;
  ariaDescription?: string;
  isSelected: boolean;
  nameClassName?: string;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  onFileClick: () => void;
  pastePath: string;
}

interface FileTreeListProps {
  header: (controls: FileTreeControls) => ReactNode;
  height: number;
  label: string;
  onRootMissing?: () => void;
  ref?: Ref<FileTreeHandle>;
  rootPath: string;
  rowOptions: (node: FileTreeNode) => FileTreeRowOptions;
  selectedPath: string | null;
}

interface FileTreeContext {
  expandedPaths: ReadonlySet<string>;
  revealRequest: RevealRequest | null;
  rootPath: string;
  rowOptions: (node: FileTreeNode) => FileTreeRowOptions;
  toggle: (path: string) => void;
  finishReveal: (request: RevealRequest) => void;
}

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

  useEffect(() => {
    if (!revealRequest || revealRequest.path !== node.path) {
      return;
    }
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
