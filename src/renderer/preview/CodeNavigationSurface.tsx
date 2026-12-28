import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CodeLocation, CodeNavigationOrigin } from "../../shared/code-navigation";
import { invoke } from "../lib/ipc";
import { resultDataOrNull } from "../lib/result";
import type { ScrollTarget } from "./previewSelection";
import {
  findCodeCell,
  isSameRange,
  locateSymbol,
  type CodeSymbol,
  type PointerPosition,
  type SurfaceLine,
} from "./symbolLocation";
import styles from "./preview.module.css";

const LINK_HIGHLIGHT_NAME = "code-symbol-link";
// Cmd+C や Cmd+F のようなショートカットの途中で、解析サーバーを起動しないための短い待ち。
const HOVER_RESOLVE_DELAY_MS = 100;

// 表示中のファイルと、問い合わせの答えの使い方。
export interface CodeNavigationTarget {
  worktreeId: string;
  path: string;
  // 画面に出している本文。
  content: string;
  onOpenLocation: (location: CodeLocation) => void;
  onFindReferences: (origin: CodeNavigationOrigin) => void;
}

interface CodeNavigationSurfaceProps {
  lines: readonly SurfaceLine[];
  // 対象外のファイルでは渡さない。渡さなければ、ただの入れ物になる。
  target?: CodeNavigationTarget;
  // 開いている場所。変わったら、待っている答えを捨てる。
  scrollTarget: ScrollTarget;
  // 定義ジャンプにならなかった、普通のクリック。
  onClick: (event: MouseEvent<HTMLDivElement>) => void;
  children: ReactNode;
}

interface HoverQuery {
  symbol: CodeSymbol;
  id: number;
  timer: ReturnType<typeof setTimeout> | null;
  state: "pending" | "resolved";
  location: CodeLocation | null;
}

interface HoverSource {
  worktreeId: string;
  path: string;
  content: string;
}

// コードの行を並べる入れ物。Cmd を押しながら指している識別子に定義があるときだけ下線を引き、
// クリックで定義へ移る。
export function CodeNavigationSurface({
  lines,
  target,
  scrollTarget,
  onClick,
  children,
}: CodeNavigationSurfaceProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<PointerPosition | null>(null);
  const source = target
    ? { worktreeId: target.worktreeId, path: target.path, content: target.content }
    : null;
  const { hasLink, clearHover, updateLink, getResolvedLocation } = useHoverDefinition(
    surfaceRef,
    pointerRef,
    lines,
    source,
    scrollTarget,
  );

  // 答えやメニューを待っている、最後の操作。別の場所を操作したり、別のファイルや画面へ
  // 移ったりしたら進めて、古い答えで画面を動かさない。
  const operationIdRef = useRef(0);
  useEffect(
    () => () => {
      operationIdRef.current += 1;
    },
    [scrollTarget],
  );

  const handleClick = (event: MouseEvent<HTMLDivElement>): void => {
    const operationId = ++operationIdRef.current;
    if (!target || !event.metaKey) {
      clearHover();
      onClick(event);
      return;
    }
    const symbol = locateSymbol(event.currentTarget, lines, toPointerPosition(event))?.symbol;
    if (!symbol || window.getSelection()?.isCollapsed === false) {
      return;
    }
    const cached = getResolvedLocation(symbol);
    if (cached.resolved) {
      if (cached.location) {
        target.onOpenLocation(cached.location);
      }
      return;
    }
    clearHover();
    const origin = toOrigin(target.path, target.content, symbol);
    void invoke("codeNavigation:findDefinition", target.worktreeId, origin).then((result) => {
      const location = resultDataOrNull(result);
      if (location && operationIdRef.current === operationId) {
        target.onOpenLocation(location);
      }
    });
  };

  const handleContextMenu = (event: MouseEvent<HTMLDivElement>): void => {
    if (!target || !findCodeCell(event.target as Element)) {
      return;
    }
    event.preventDefault();
    const operationId = ++operationIdRef.current;
    const symbol = locateSymbol(event.currentTarget, lines, toPointerPosition(event))?.symbol;
    void invoke("codeNavigation:showCodeMenu", symbol !== undefined).then((result) => {
      if (symbol && resultDataOrNull(result) && operationIdRef.current === operationId) {
        target.onFindReferences(toOrigin(target.path, target.content, symbol));
      }
    });
  };

  return (
    <div
      ref={surfaceRef}
      className={`${styles.codeNavigationSurface} ${hasLink ? styles.linked : ""}`}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onMouseMove={(event) => {
        pointerRef.current = toPointerPosition(event);
        updateLink(event.metaKey);
      }}
      onMouseLeave={() => {
        pointerRef.current = null;
        clearHover();
      }}
    >
      {children}
    </div>
  );
}

// Cmd を押しながら指している識別子に定義があるかを問い合わせ、飛べるときだけ下線を引く。
function useHoverDefinition(
  surfaceRef: RefObject<HTMLDivElement | null>,
  pointerRef: RefObject<PointerPosition | null>,
  lines: readonly SurfaceLine[],
  source: HoverSource | null,
  scrollTarget: ScrollTarget,
) {
  const hoverStateRef = useRef<{ nextId: number; active: HoverQuery | null }>({
    nextId: 0,
    active: null,
  });
  const [linkRange, setLinkRange] = useState<Range | null>(null);
  const worktreeId = source?.worktreeId;
  const targetPath = source?.path;
  const targetContent = source?.content;

  const clearHover = useCallback((): void => {
    const active = hoverStateRef.current.active;
    if (active?.timer) {
      clearTimeout(active.timer);
    }
    hoverStateRef.current.active = null;
    setLinkRange((current) => (current === null ? current : null));
  }, []);

  const updateLink = useCallback(
    (isCommandPressed: boolean): void => {
      const surface = surfaceRef.current;
      const pointer = pointerRef.current;
      const activeSource =
        worktreeId !== undefined && targetPath !== undefined && targetContent !== undefined
          ? { worktreeId, path: targetPath, content: targetContent }
          : null;
      const pointed =
        isCommandPressed && surface && pointer && activeSource
          ? locateSymbol(surface, lines, pointer)
          : null;
      if (!activeSource || !pointed) {
        clearHover();
        return;
      }
      if (isSameSymbol(hoverStateRef.current.active?.symbol ?? null, pointed.symbol)) {
        return;
      }
      clearHover();
      const id = ++hoverStateRef.current.nextId;
      const query: HoverQuery = {
        symbol: pointed.symbol,
        id,
        timer: null,
        state: "pending",
        location: null,
      };
      query.timer = setTimeout(() => {
        query.timer = null;
        const origin = toOrigin(activeSource.path, activeSource.content, query.symbol);
        void invoke("codeNavigation:findDefinition", activeSource.worktreeId, origin).then(
          (result) => {
            if (hoverStateRef.current.active?.id !== id) {
              return;
            }
            const location = resultDataOrNull(result);
            query.state = "resolved";
            query.location = location;
            const nextRange = location ? pointed.range : null;
            setLinkRange((current) => (isSameRange(current, nextRange) ? current : nextRange));
          },
        );
      }, HOVER_RESOLVE_DELAY_MS);
      hoverStateRef.current.active = query;
    },
    [clearHover, lines, pointerRef, surfaceRef, targetContent, targetPath, worktreeId],
  );

  useCommandKeyHover(worktreeId !== undefined, updateLink, clearHover);
  useEffect(
    () => () => clearHover(),
    [clearHover, lines, scrollTarget, targetContent, targetPath, worktreeId],
  );
  useLinkHighlight(linkRange);

  const getResolvedLocation = useCallback(
    (symbol: CodeSymbol): { resolved: boolean; location: CodeLocation | null } => {
      const active = hoverStateRef.current.active;
      return active?.state === "resolved" && isSameSymbol(active.symbol, symbol)
        ? { resolved: true, location: active.location }
        : { resolved: false, location: null };
    },
    [],
  );

  const hasLink = linkRange !== null;
  return useMemo(
    () => ({ hasLink, clearHover, updateLink, getResolvedLocation }),
    [clearHover, getResolvedLocation, hasLink, updateLink],
  );
}

function useCommandKeyHover(
  isEnabled: boolean,
  updateLink: (isCommandPressed: boolean) => void,
  clearHover: () => void,
): void {
  useEffect(() => {
    if (!isEnabled) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Meta") {
        updateLink(true);
      } else if (event.metaKey) {
        clearHover();
      }
    };
    const handleKeyUp = (event: KeyboardEvent): void => {
      if (event.key === "Meta") {
        clearHover();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", clearHover);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", clearHover);
    };
  }, [clearHover, isEnabled, updateLink]);
}

function useLinkHighlight(linkRange: Range | null): void {
  useEffect(() => {
    if (!linkRange) {
      return;
    }
    CSS.highlights.set(LINK_HIGHLIGHT_NAME, new Highlight(linkRange));
    return () => {
      CSS.highlights.delete(LINK_HIGHLIGHT_NAME);
    };
  }, [linkRange]);
}

function toPointerPosition(event: MouseEvent): PointerPosition {
  return { x: event.clientX, y: event.clientY };
}

function isSameSymbol(a: CodeSymbol | null, b: CodeSymbol | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.lineNumber === b.lineNumber &&
    a.column === b.column &&
    a.name === b.name
  );
}

function toOrigin(
  path: string,
  content: string,
  { lineNumber, column, name }: CodeSymbol,
): CodeNavigationOrigin {
  return { path, content, line: lineNumber, column, symbolName: name };
}
