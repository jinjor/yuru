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
import type { DirectoryEntry } from "../../../../shared/filesystem";
import { EmptyState } from "../../../lib/EmptyState";
import { beginPastePathDrag, endPastePathDrag, setFileDownloadDrag } from "../../../lib/fileDrag";
import { useLive, type LiveState } from "../../../lib/useLive";
import styles from "./FileTreeList.module.css";

type FileTreeNameTone = "modified" | "added" | "conflicted" | "ignored";

const NAME_TONE_CLASSES: Record<FileTreeNameTone, string> = {
  modified: styles.modified,
  added: styles.added,
  conflicted: styles.conflicted,
  ignored: styles.ignored,
};

const ROOT_DIRECTORY_PATH = "";

type DirectoryListing = LiveState<DirectoryEntry[] | null>;

type DirectoryTreeStatus = "loading" | "empty" | "ready" | "missing";

function getDirectoryTreeStatus(rootListing: DirectoryListing): DirectoryTreeStatus {
  if (getListedNodes(rootListing).length > 0) {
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

function getListedNodes(listing: DirectoryListing): DirectoryEntry[] {
  return listing.failed ? [] : (listing.value ?? []);
}

function listAncestorPaths(path: string): string[] {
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
  ariaDescription?: string;
  isSelected: boolean;
  isTestFile?: boolean;
  nameTone?: FileTreeNameTone;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  onFileClick: () => void;
  pastePath: string;
}

interface FileTreeListProps {
  renderHeader: (controls: FileTreeControls) => ReactNode;
  height: number;
  label: string;
  onRootMissing?: () => void;
  ref?: Ref<FileTreeHandle>;
  rootPath: string | null;
  getRowOptions: (node: DirectoryEntry) => FileTreeRowOptions;
  selectedPath: string | null;
}

interface FileTreeContext {
  expandedPaths: ReadonlySet<string>;
  revealRequest: RevealRequest | null;
  rootPath: string;
  getRowOptions: (node: DirectoryEntry) => FileTreeRowOptions;
  toggle: (path: string) => void;
  finishReveal: (request: RevealRequest) => void;
}

export function FileTreeList({
  renderHeader,
  height,
  label,
  onRootMissing,
  ref,
  rootPath,
  getRowOptions,
  selectedPath,
}: FileTreeListProps) {
  const [expandedPaths, setExpandedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [revealRequest, setRevealRequest] = useState<RevealRequest | null>(null);
  const [revealedSelectedPath, setRevealedSelectedPath] = useState<string | null>(null);

  const reveal = (request: RevealRequest): void => {
    const openedPaths = listAncestorPaths(request.path);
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

  const collapseAll = (): void => {
    setExpandedPaths(new Set());
  };

  const expandOnlyToShow = (paths: readonly string[]): void => {
    setExpandedPaths(new Set(paths.flatMap(listAncestorPaths)));
  };

  const toggle = (path: string): void => {
    setExpandedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const finishReveal = (request: RevealRequest): void => {
    setRevealRequest((prev) => (prev === request ? null : prev));
  };

  const renderTreeHeader = (status: DirectoryTreeStatus): ReactNode =>
    renderHeader({ status, collapseAll, expandOnlyToShow });

  if (rootPath === null) {
    return (
      <>
        {renderTreeHeader("loading")}
        <div className={styles.fileTree} role="tree" aria-label={label} style={{ height }}>
          <EmptyState>Loading files...</EmptyState>
        </div>
      </>
    );
  }

  const context: FileTreeContext = {
    expandedPaths,
    revealRequest,
    rootPath,
    getRowOptions,
    toggle,
    finishReveal,
  };

  return (
    <LoadedFileTree
      context={context}
      height={height}
      label={label}
      onRootMissing={onRootMissing}
      renderHeader={renderTreeHeader}
    />
  );
}

interface LoadedFileTreeProps {
  context: FileTreeContext;
  height: number;
  label: string;
  onRootMissing?: () => void;
  renderHeader: (status: DirectoryTreeStatus) => ReactNode;
}

function LoadedFileTree({
  context,
  height,
  label,
  onRootMissing,
  renderHeader,
}: LoadedFileTreeProps) {
  const rootListing = useLive("filesystem:directory", context.rootPath, ROOT_DIRECTORY_PATH);
  const status = getDirectoryTreeStatus(rootListing);

  useEffect(() => {
    if (status === "missing") {
      onRootMissing?.();
    }
  }, [onRootMissing, status]);

  return (
    <>
      {renderHeader(status)}
      <div className={styles.fileTree} role="tree" aria-label={label} style={{ height }}>
        {status === "loading" ? (
          <EmptyState>Loading files...</EmptyState>
        ) : status === "ready" ? (
          <FileTreeRows context={context} depth={0} nodes={getListedNodes(rootListing)} />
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
  nodes: readonly DirectoryEntry[];
}

function FileTreeRows({ context, depth, nodes }: FileTreeRowsProps) {
  return (
    <>
      {nodes.map((node) =>
        node.kind === "directory" && context.expandedPaths.has(node.path) ? (
          <OpenDirectory key={node.path} context={context} depth={depth} node={node} />
        ) : (
          <FileTreeRow
            key={node.path}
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
  node: DirectoryEntry;
}

function OpenDirectory({ context, depth, node }: OpenDirectoryProps) {
  const listing = useLive("filesystem:directory", context.rootPath, node.path);
  return (
    <>
      <FileTreeRow context={context} depth={depth} isLoading={listing.loading} isOpen node={node} />
      <FileTreeRows context={context} depth={depth + 1} nodes={getListedNodes(listing)} />
    </>
  );
}

interface FileTreeRowProps {
  context: FileTreeContext;
  depth: number;
  isLoading: boolean;
  isOpen: boolean;
  node: DirectoryEntry;
}

function FileTreeRow({ context, depth, isLoading, isOpen, node }: FileTreeRowProps) {
  const { finishReveal, revealRequest, toggle } = context;
  const {
    ariaDescription,
    isSelected,
    isTestFile,
    nameTone,
    onContextMenu,
    onFileClick,
    pastePath,
  } = context.getRowOptions(node);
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
          setFileDownloadDrag(event.dataTransfer, node.absolutePath, node.name);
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
        className={`${styles.fileTreeName} ${isDirectory ? styles.directory : styles.file} ${nameTone ? NAME_TONE_CLASSES[nameTone] : ""} ${isTestFile ? styles.testFile : ""}`}
      >
        {node.name}
        {isLoading && <span aria-hidden="true">...</span>}
      </span>
    </div>
  );
}
