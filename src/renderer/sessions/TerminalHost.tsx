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
import { hasPastePathDrag, readPastePathDrag } from "../lib/fileDrag";
import { findTerminalLinksInBufferLine } from "./terminalBufferLinks";
import { invoke, send, subscribe } from "../lib/ipc";
import styles from "./sessions.module.css";

// クリックした場所 (viewport の座標)。行き先を選ばせる浮き窓をそこに出す。
export interface PathLinkPosition {
  x: number;
  y: number;
}

interface TerminalHostProps {
  // URL のリンクを開いたときに Bookmarks へ足す topic。null なら足さない。
  bookmarkTopicId: string | null;
  currentGitHubRepoSlug: string | null;
  // ファイルまたはディレクトリへのパスリンクのクリック。行き先の判定は受け取る側が行う。
  onPathLinkActivate: (
    targetPath: string,
    line: number | undefined,
    position: PathLinkPosition,
  ) => void;
  terminalRuntimeId: string;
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
  bookmarkTopicId,
  currentGitHubRepoSlug,
  onPathLinkActivate,
  terminalRuntimeId,
}: TerminalHostProps) {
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
  const onPathLinkActivateRef = useRef(onPathLinkActivate);
  const bookmarkTopicIdRef = useRef(bookmarkTopicId);
  useLayoutEffect(() => {
    onPathLinkActivateRef.current = onPathLinkActivate;
    bookmarkTopicIdRef.current = bookmarkTopicId;
  }, [onPathLinkActivate, bookmarkTopicId]);

  // URL リンクをクリックしたら開くだけでなく topic のブックマークにも登録する。
  // 重複は main 側で除外される。
  const registerUrlBookmark = useCallback((url: string): void => {
    const topicId = bookmarkTopicIdRef.current;
    if (topicId !== null) {
      void invoke("bookmarks:add", topicId, url);
    }
  }, []);

  const fitTerminal = useCallback((): void => {
    if (!terminalRef.current) {
      return;
    }

    terminalRef.current.fitAddon.fit();
    send(
      "terminalRuntimes:resizePty",
      terminalRuntimeId,
      terminalRef.current.term.cols,
      terminalRef.current.term.rows,
    );
  }, [terminalRuntimeId]);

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
      // OSC 8 ハイパーリンクも既定ブラウザで開く。未設定だと xterm.js 内蔵の
      // confirm ダイアログ + window.open が走り、Electron の子ウインドウが開いてしまう。
      linkHandler: {
        activate(_event, uri): void {
          registerUrlBookmark(uri);
          void invoke("externalUrl:open", uri);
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
        const matches = findTerminalLinksInBufferLine(
          term.buffer.active,
          term.cols,
          bufferLineNumber,
          currentGitHubRepoSlug,
        );

        if (matches.length === 0) {
          callback(undefined);
          return;
        }

        const links = matches.map((entry): ILink => {
          return {
            range: entry.range,
            text: entry.text,
            decorations: { pointerCursor: true, underline: true },
            activate(event: MouseEvent): void {
              if (entry.kind === "url") {
                registerUrlBookmark(entry.url);
                void invoke("externalUrl:open", entry.url);
                return;
              }

              onPathLinkActivateRef.current(entry.path, entry.line, {
                x: event.clientX,
                y: event.clientY,
              });
            },
          };
        });
        callback(links);
      },
    } satisfies ILinkProvider);

    const textEncoder = new TextEncoder();
    term.attachCustomKeyEventHandler((event) => {
      const sequence = terminalKeySequence(event);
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

    // 旧形式のマウス報告は UTF-8 の文字列ではなく、生のバイトとして PTY に送る。
    term.onBinary((data) => {
      send(
        "terminalRuntimes:writePty",
        terminalRuntimeId,
        Uint8Array.from(data, (char) => char.charCodeAt(0)),
      );
    });

    term.onResize(({ cols, rows }) => {
      send("terminalRuntimes:resizePty", terminalRuntimeId, cols, rows);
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
  }, [currentGitHubRepoSlug, fitTerminal, registerUrlBookmark, terminalRuntimeId]);

  // 枠の大きさが変わったら、端末を合わせ直す。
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
      className={`${styles.terminalHost} ${fileDropTarget.isDragOver ? styles.fileDropTarget : ""}`}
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

function terminalKeySequence(event: KeyboardEvent): string | null {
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
