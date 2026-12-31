import "@xterm/xterm/css/xterm.css";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ILink, type ILinkProvider } from "@xterm/xterm";
import {
  type DragEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { TerminalRuntimeId } from "../../../shared/terminal-runtimes";
import { hasPastePathDrag, readPastePathDrag } from "../../lib/fileDrag";
import { invoke, send, subscribe } from "../../lib/ipc";
import {
  provideTerminalLinks,
  type TerminalLinkHandlers,
  type TerminalLinkPosition,
} from "./terminalLinkProvider";
import type { ExtraTerminalLink, ExtraTerminalLinkFinder } from "./terminalLinks";
import styles from "./TerminalHost.module.css";

export type { ExtraTerminalLink, ExtraTerminalLinkFinder, TerminalLinkPosition };

interface TerminalHostProps extends TerminalLinkHandlers {
  terminalRuntimeId: TerminalRuntimeId;
  remoteSize?: { cols: number; rows: number } | null;
}

interface TerminalInstance {
  term: Terminal;
  fitAddon: FitAddon;
  container: HTMLDivElement;
}

interface PastePathDropTarget {
  isDragOver: boolean;
  onDragEnter: (event: DragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
}

export function TerminalHost({
  terminalRuntimeId,
  onUrlActivate,
  onPathLinkActivate,
  findExtraLinks,
  remoteSize = null,
}: TerminalHostProps) {
  const remoteCols = remoteSize?.cols ?? null;
  const remoteRows = remoteSize?.rows ?? null;
  const isRemote = remoteCols !== null && remoteRows !== null;
  const containerRef = useRef<HTMLDivElement>(null);
  const terminalRef = useRef<TerminalInstance | null>(null);
  const pasteDroppedPath = useCallback((path: string): void => {
    const term = terminalRef.current?.term;
    if (!term) {
      return;
    }
    term.focus();
    term.paste(path);
  }, []);
  const fileDropTarget = usePastePathDrop(pasteDroppedPath);
  const linkHandlersRef = useRef({ onUrlActivate, onPathLinkActivate, findExtraLinks });
  useLayoutEffect(() => {
    linkHandlersRef.current = { onUrlActivate, onPathLinkActivate, findExtraLinks };
  }, [onUrlActivate, onPathLinkActivate, findExtraLinks]);

  const fitTerminal = useCallback((): void => {
    const isLaidOut = (containerRef.current?.offsetWidth ?? 0) > 0;
    if (!terminalRef.current || !isLaidOut) {
      return;
    }
    if (remoteCols !== null && remoteRows !== null) {
      terminalRef.current.term.resize(remoteCols, remoteRows);
      return;
    }

    terminalRef.current.fitAddon.fit();
    send(
      "terminalRuntimes:resizePty",
      terminalRuntimeId,
      terminalRef.current.term.cols,
      terminalRef.current.term.rows,
    );
  }, [remoteCols, remoteRows, terminalRuntimeId]);

  useEffect(() => {
    if (!containerRef.current) {
      return;
    }

    const container = document.createElement("div");
    container.className = styles.terminal;
    container.style.display = "block";

    const term = new Terminal({
      cursorBlink: true,
      fontSize: 12,
      fontFamily: "Menlo, Monaco, monospace",
      scrollback: 4000,
      linkHandler: {
        activate(_event, uri): void {
          linkHandlersRef.current.onUrlActivate(uri);
        },
      },
      theme: {
        background: "#0f141c",
        foreground: "#d8e1ef",
      },
    });

    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    containerRef.current.appendChild(container);
    term.open(container);

    term.registerLinkProvider({
      provideLinks(bufferLineNumber: number, callback: (links: ILink[] | undefined) => void): void {
        callback(
          provideTerminalLinks(
            term.buffer.active,
            term.cols,
            bufferLineNumber,
            linkHandlersRef.current,
          ),
        );
      },
    } satisfies ILinkProvider);

    const textEncoder = new TextEncoder();
    term.attachCustomKeyEventHandler((event) => {
      const sequence = getTerminalKeySequence(event);
      if (sequence) {
        if (event.type === "keydown") {
          event.preventDefault();
          event.stopPropagation();
          send("terminalRuntimes:writePty", terminalRuntimeId, textEncoder.encode(sequence));
        }
        return false;
      }
      return true;
    });

    term.onData((data) => {
      send("terminalRuntimes:writePty", terminalRuntimeId, textEncoder.encode(data));
    });

    term.onBinary((data) => {
      send(
        "terminalRuntimes:writePty",
        terminalRuntimeId,
        Uint8Array.from(data, (char) => char.charCodeAt(0)),
      );
    });

    term.onResize(({ cols, rows }) => {
      if (!isRemote) {
        send("terminalRuntimes:resizePty", terminalRuntimeId, cols, rows);
      }
    });

    terminalRef.current = { term, fitAddon, container };

    let disposed = false;
    const disposePtyListener = subscribe(
      "terminalRuntimes:ptyData",
      (dataTerminalRuntimeId, data) => {
        if (disposed || dataTerminalRuntimeId !== terminalRuntimeId || !terminalRef.current) {
          return;
        }

        terminalRef.current.term.write(data);
      },
    );

    requestAnimationFrame(() => {
      if (disposed || !terminalRef.current) {
        return;
      }

      fitTerminal();
      term.focus();
      void invoke("terminalRuntimes:attachPty", terminalRuntimeId).then((result) => {
        if (disposed || !terminalRef.current) {
          return;
        }
        if (!result.ok) {
          fitTerminal();
          return;
        }

        term.reset();
        term.write(result.data, () => {
          if (disposed) {
            return;
          }

          fitTerminal();
          void invoke("terminalRuntimes:readyPty", terminalRuntimeId);
        });
      });
    });

    return () => {
      disposed = true;
      disposePtyListener();
      void invoke("terminalRuntimes:detachPty", terminalRuntimeId);
      terminalRef.current = null;
      term.dispose();
      container.remove();
    };
  }, [fitTerminal, isRemote, terminalRuntimeId]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }
    const observer = new ResizeObserver(() => {
      fitTerminal();
    });
    observer.observe(container);
    return () => {
      observer.disconnect();
    };
  }, [fitTerminal]);

  return (
    <div
      ref={containerRef}
      className={`${styles.terminalHost} ${isRemote ? styles.remote : ""} ${fileDropTarget.isDragOver ? styles.fileDropTarget : ""}`}
      inert={isRemote}
      onDragEnter={fileDropTarget.onDragEnter}
      onDragLeave={fileDropTarget.onDragLeave}
      onDragOver={fileDropTarget.onDragOver}
      onDrop={fileDropTarget.onDrop}
    />
  );
}

function usePastePathDrop(onPathDrop: (path: string) => void): PastePathDropTarget {
  const dragDepthRef = useRef(0);
  const [isDragOver, setIsDragOver] = useState(false);

  return useMemo(() => {
    const onDragEnter = (event: DragEvent<HTMLDivElement>): void => {
      if (!hasPastePathDrag(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      dragDepthRef.current += 1;
      setIsDragOver(true);
    };

    const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
      if (!hasPastePathDrag(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    };

    const onDragLeave = (event: DragEvent<HTMLDivElement>): void => {
      if (!hasPastePathDrag(event.dataTransfer)) {
        return;
      }
      dragDepthRef.current = Math.max(dragDepthRef.current - 1, 0);
      if (dragDepthRef.current === 0) {
        setIsDragOver(false);
      }
    };

    const onDrop = (event: DragEvent<HTMLDivElement>): void => {
      if (!hasPastePathDrag(event.dataTransfer)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragOver(false);
      onPathDrop(readPastePathDrag(event.dataTransfer));
    };

    return { isDragOver, onDragEnter, onDragLeave, onDragOver, onDrop };
  }, [isDragOver, onPathDrop]);
}

function getTerminalKeySequence(event: KeyboardEvent): string | null {
  if (event.key === "Enter" && event.shiftKey) {
    return "\x1b[13;2u";
  }

  if (!event.metaKey || event.shiftKey || event.ctrlKey || event.altKey) {
    return null;
  }

  if (event.key === "ArrowLeft") {
    return "\x1bOH";
  }

  if (event.key === "ArrowRight") {
    return "\x1bOF";
  }

  return null;
}
