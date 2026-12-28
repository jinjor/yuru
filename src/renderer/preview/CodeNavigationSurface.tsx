import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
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

// コードの行を並べる入れ物。Cmd を押している間は、ポインタの下の識別子に下線を引き、クリックを
// 定義ジャンプにする。
export function CodeNavigationSurface({
  lines,
  target,
  scrollTarget,
  onClick,
  children,
}: CodeNavigationSurfaceProps) {
  const surfaceRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<PointerPosition | null>(null);
  const [linkRange, setLinkRange] = useState<Range | null>(null);
  const isEnabled = target !== undefined;

  const updateLink = useCallback(
    (isCommandPressed: boolean): void => {
      const surface = surfaceRef.current;
      const pointer = pointerRef.current;
      const next =
        isEnabled && isCommandPressed && surface && pointer
          ? (locateSymbol(surface, lines, pointer)?.range ?? null)
          : null;
      setLinkRange((current) => (isSameRange(current, next) ? current : next));
    },
    [isEnabled, lines],
  );

  // Cmd はポインタを止めたままでも押される。
  useEffect(() => {
    if (!isEnabled) {
      return;
    }
    const handleKey = (event: KeyboardEvent): void => {
      if (event.key === "Meta") {
        updateLink(event.type === "keydown");
      }
    };
    // Cmd+Tab などで離れると、keyup は届かない。
    const clearLink = (): void => setLinkRange(null);
    window.addEventListener("keydown", handleKey);
    window.addEventListener("keyup", handleKey);
    window.addEventListener("blur", clearLink);
    return () => {
      window.removeEventListener("keydown", handleKey);
      window.removeEventListener("keyup", handleKey);
      window.removeEventListener("blur", clearLink);
    };
  }, [isEnabled, updateLink]);

  // 行が変わると、下線を引いていた文字は別のものになる。
  useEffect(() => () => setLinkRange(null), [lines]);

  // 検索の強調と重ねられて、行を描き直さずに済むよう、DOM を変えずに塗る。
  useEffect(() => {
    if (!linkRange) {
      return;
    }
    CSS.highlights.set(LINK_HIGHLIGHT_NAME, new Highlight(linkRange));
    return () => {
      CSS.highlights.delete(LINK_HIGHLIGHT_NAME);
    };
  }, [linkRange]);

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
      onClick(event);
      return;
    }
    const symbol = locateSymbol(event.currentTarget, lines, toPointerPosition(event))?.symbol;
    if (!symbol || window.getSelection()?.isCollapsed === false) {
      return;
    }
    const origin = toOrigin(target, symbol);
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
        target.onFindReferences(toOrigin(target, symbol));
      }
    });
  };

  return (
    <div
      ref={surfaceRef}
      className={`${styles.codeNavigationSurface} ${linkRange ? styles.linked : ""}`}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onMouseMove={(event) => {
        pointerRef.current = toPointerPosition(event);
        updateLink(event.metaKey);
      }}
      onMouseLeave={() => {
        pointerRef.current = null;
        updateLink(false);
      }}
    >
      {children}
    </div>
  );
}

function toPointerPosition(event: MouseEvent): PointerPosition {
  return { x: event.clientX, y: event.clientY };
}

function toOrigin(
  { path, content }: CodeNavigationTarget,
  { lineNumber, column, name }: CodeSymbol,
): CodeNavigationOrigin {
  return { path, content, line: lineNumber, column, symbolName: name };
}
