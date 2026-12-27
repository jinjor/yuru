import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { coverDuringDrag } from "./dragOverlay";
import { clamp } from "./layout";
import styles from "./Reorder.module.css";

// これ未満で離したら並び替えではなくクリック。
const DRAG_THRESHOLD_PX = 4;
// スクロールコンテナの端から何 px を自動スクロールの反応域にするか。端で最大速度になる。
const AUTO_SCROLL_ZONE_PX = 28;
const AUTO_SCROLL_MAX_SPEED_PX = 14;

type ReorderAxis = "vertical" | "horizontal";

interface ReorderItemMetrics {
  // スクロールコンテナの content 座標 (viewport 座標 + スクロール量)。この座標で持つと
  // 自動スクロールしても測り直さずに済む。
  start: number;
  size: number;
}

// 縦か横かで読む座標が変わるだけなので、軸の違いはこの表に閉じる。
interface AxisAccess {
  overflowProperty: "overflowY" | "overflowX";
  pointerPosition: (event: { clientX: number; clientY: number }) => number;
  rectStart: (rect: DOMRect) => number;
  rectSize: (rect: DOMRect) => number;
  rectEnd: (rect: DOMRect) => number;
  scroll: (container: HTMLElement) => number;
  setScroll: (container: HTMLElement, next: number) => void;
  maxScroll: (container: HTMLElement) => number;
  translate: (offset: number) => string;
}

const AXIS_ACCESS: Record<ReorderAxis, AxisAccess> = {
  vertical: {
    overflowProperty: "overflowY",
    pointerPosition: (event) => event.clientY,
    rectStart: (rect) => rect.top,
    rectSize: (rect) => rect.height,
    rectEnd: (rect) => rect.bottom,
    scroll: (container) => container.scrollTop,
    setScroll: (container, next) => {
      container.scrollTop = next;
    },
    maxScroll: (container) => container.scrollHeight - container.clientHeight,
    translate: (offset) => `translateY(${offset}px)`,
  },
  horizontal: {
    overflowProperty: "overflowX",
    pointerPosition: (event) => event.clientX,
    rectStart: (rect) => rect.left,
    rectSize: (rect) => rect.width,
    rectEnd: (rect) => rect.right,
    scroll: (container) => container.scrollLeft,
    setScroll: (container, next) => {
      container.scrollLeft = next;
    },
    maxScroll: (container) => container.scrollWidth - container.clientWidth,
    translate: (offset) => `translateX(${offset}px)`,
  },
};

interface DragSession {
  axis: AxisAccess;
  itemIds: readonly string[];
  metrics: ReorderItemMetrics[];
  fromIndex: number;
  // 掴んだ項目が占める幅 (項目の大きさ + 隣との隙間)。どく項目はこの分だけずれる。
  slotSize: number;
  minOffset: number;
  maxOffset: number;
  // スクロール可能な最も近い祖先。無ければ null (自動スクロールせず viewport 座標で扱う)。
  scrollContainer: HTMLElement | null;
  containerStart: number;
  containerEnd: number;
  startContentPosition: number;
  pointerPosition: number;
  targetIndex: number;
  frameId: number;
}

interface DragView {
  axis: AxisAccess;
  itemIds: readonly string[];
  itemId: string;
  fromIndex: number;
  targetIndex: number;
  offset: number;
  slotSize: number;
}

interface ReorderGroupContextValue {
  axis: ReorderAxis;
  view: DragView | null;
  registerItem: (itemId: string, element: HTMLElement | null) => void;
  startDrag: (itemId: string, event: ReactPointerEvent) => void;
}

interface ReorderItemContextValue {
  startDrag: (event: ReactPointerEvent) => void;
  registerHandle: () => () => void;
}

const ReorderGroupContext = createContext<ReorderGroupContextValue | null>(null);
const ReorderItemContext = createContext<ReorderItemContextValue | null>(null);

interface ReorderGroupProps {
  // 現在の並び。ドラッグ中にこれが変わったら書き込まずに取り消す。
  itemIds: readonly string[];
  // 項目が縦に並ぶか横に並ぶか。既定は縦。
  axis?: ReorderAxis;
  // 並びが変わって離したときだけ呼ぶ。渡すのは並び替え後の全 ID と、動かした項目の ID。
  onReorder: (itemIds: string[], movedItemId: string) => void;
  children: ReactNode;
}

// 1 つの入れ物の中を 1 次元に並び替える範囲を宣言する。配下の ReorderItem が
// ドラッグで移動し、落ちる場所を空けるために他の ReorderItem が 1 スロット分ずれる。
export function ReorderGroup({
  itemIds,
  axis = "vertical",
  onReorder,
  children,
}: ReorderGroupProps) {
  const elementsByIdRef = useRef<Map<string, HTMLElement>>(new Map());
  const stopRef = useRef<(() => void) | null>(null);
  const [view, setView] = useState<DragView | null>(null);

  const registerItem = useCallback((itemId: string, element: HTMLElement | null): void => {
    if (element) {
      elementsByIdRef.current.set(itemId, element);
    } else {
      elementsByIdRef.current.delete(itemId);
    }
  }, []);

  const startDrag = useCallback(
    (itemId: string, event: ReactPointerEvent): void => {
      if (event.button !== 0 || stopRef.current) {
        return;
      }
      stopRef.current = runReorderDrag({
        axisAccess: AXIS_ACCESS[axis],
        elementsById: elementsByIdRef.current,
        itemIds: [...itemIds],
        itemId,
        startEvent: event,
        onViewChange: setView,
        onReorder,
        onFinished: () => {
          stopRef.current = null;
        },
      });
    },
    [axis, itemIds, onReorder],
  );

  const itemIdsKey = itemIds.join("\n");
  useEffect(() => {
    // ドラッグ中に項目が増減すると開始時に測った矩形が実物と食い違うため、取り消す。
    return () => {
      stopRef.current?.();
    };
  }, [itemIdsKey]);

  const contextValue = useMemo<ReorderGroupContextValue>(
    () => ({ axis, view, registerItem, startDrag }),
    [axis, view, registerItem, startDrag],
  );

  return <ReorderGroupContext value={contextValue}>{children}</ReorderGroupContext>;
}

interface ReorderItemProps {
  id: string;
  children: ReactNode;
  // 掴まれている間だけ、項目を包む要素に足す class。中身の側が、掴まれている間の見た目を
  // 「この class の直下の自分」として書く。
  draggingClassName?: string;
}

// 並び替え対象の 1 項目。中身は任意の UI でよい。内側に ReorderHandle を置かなければ
// 項目全体がドラッグの開始点になり、置いた場合は ReorderHandle の中だけになる。
export function ReorderItem({ id, children, draggingClassName }: ReorderItemProps) {
  const group = useContext(ReorderGroupContext);
  if (!group) {
    throw new Error("ReorderItem must be used inside a ReorderGroup.");
  }
  const handleCountRef = useRef(0);
  const { axis, view, registerItem, startDrag: startGroupDrag } = group;

  const setRef = useCallback(
    (element: HTMLDivElement | null): void => {
      registerItem(id, element);
    },
    [id, registerItem],
  );

  const startDrag = useCallback(
    (event: ReactPointerEvent): void => {
      startGroupDrag(id, event);
    },
    [id, startGroupDrag],
  );

  const registerHandle = useCallback((): (() => void) => {
    handleCountRef.current += 1;
    return () => {
      handleCountRef.current -= 1;
    };
  }, []);

  const itemState = getItemDragState(view, id);
  const itemContext = useMemo<ReorderItemContextValue>(
    () => ({ startDrag, registerHandle }),
    [startDrag, registerHandle],
  );

  return (
    <ReorderItemContext value={itemContext}>
      <div
        ref={setRef}
        className={[
          styles.reorderItem,
          axis === "horizontal" ? styles.reorderItemHorizontal : "",
          itemState === "dragging" ? `${styles.dragging} ${draggingClassName ?? ""}` : "",
          itemState === "shift" ? styles.shift : "",
        ].join(" ")}
        style={buildItemDragStyle(view, id)}
        onPointerDown={(event) => {
          if (handleCountRef.current > 0) {
            return;
          }
          event.stopPropagation();
          startDrag(event);
        }}
      >
        {children}
      </div>
    </ReorderItemContext>
  );
}

interface ReorderHandleProps {
  children: ReactNode;
}

// ReorderItem のうち、ドラッグを始められる領域を一部に絞りたいときに包む。
export function ReorderHandle({ children }: ReorderHandleProps) {
  const item = useContext(ReorderItemContext);
  if (!item) {
    throw new Error("ReorderHandle must be used inside a ReorderItem.");
  }
  const { registerHandle, startDrag } = item;

  useEffect(() => registerHandle(), [registerHandle]);

  return (
    <span
      style={{ display: "contents" }}
      onPointerDown={(event) => {
        event.stopPropagation();
        startDrag(event);
      }}
    >
      {children}
    </span>
  );
}

interface ReorderIgnoreProps {
  children: ReactNode;
}

// 項目の中の閉じるボタンやメニューなど、ドラッグの開始点にしたくない要素を包む。
export function ReorderIgnore({ children }: ReorderIgnoreProps) {
  return (
    <span
      style={{ display: "contents" }}
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
    >
      {children}
    </span>
  );
}

interface RunReorderDragOptions {
  axisAccess: AxisAccess;
  elementsById: ReadonlyMap<string, HTMLElement>;
  itemIds: readonly string[];
  itemId: string;
  startEvent: ReactPointerEvent;
  onViewChange: (
    updater: DragView | null | ((previous: DragView | null) => DragView | null),
  ) => void;
  onReorder: (itemIds: string[], movedItemId: string) => void;
  onFinished: () => void;
}

function runReorderDrag({
  axisAccess,
  elementsById,
  itemIds,
  itemId,
  startEvent,
  onViewChange,
  onReorder,
  onFinished,
}: RunReorderDragOptions): () => void {
  const startX = startEvent.clientX;
  const startY = startEvent.clientY;
  const startPosition = axisAccess.pointerPosition(startEvent);
  let session: DragSession | null = null;
  let uncover: (() => void) | null = null;

  // ポインタの位置から落ちる位置を決め直す。ポインタが動いた時と、止まったまま
  // 自動スクロールした時の両方から呼ぶ。
  const applyPointer = (activeSession: DragSession, pointerPosition: number): void => {
    activeSession.pointerPosition = pointerPosition;
    const offset = computeDragOffset(activeSession);
    activeSession.targetIndex = resolveTargetIndex(
      activeSession.metrics,
      activeSession.fromIndex,
      activeSession.slotSize,
      offset,
    );
    onViewChange((previous) => computeNextView(previous, activeSession, itemId, offset));
  };

  const step = (): void => {
    if (!session) {
      return;
    }
    autoScroll(session, computeDragOffset(session));
    applyPointer(session, session.pointerPosition);
    session.frameId = requestAnimationFrame(step);
  };

  const stop = (): void => {
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", stop);
    onFinished();
    if (!session) {
      return;
    }
    cancelAnimationFrame(session.frameId);
    session = null;
    uncover?.();
    uncover = null;
    document.body.style.userSelect = "";
    onViewChange(null);
  };

  const handlePointerMove = (moveEvent: PointerEvent): void => {
    if (session) {
      applyPointer(session, axisAccess.pointerPosition(moveEvent));
      return;
    }
    if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD_PX) {
      return;
    }
    const started = startSession(axisAccess, elementsById, itemIds, itemId, startPosition);
    if (!started) {
      stop();
      return;
    }
    session = started;
    document.body.style.userSelect = "none";
    uncover = coverDuringDrag("grabbing");
    applyPointer(started, axisAccess.pointerPosition(moveEvent));
    step();
  };

  const handlePointerUp = (upEvent: PointerEvent): void => {
    // 最後の pointermove と pointerup が同じフレームに続けて届くこともあるので、
    // 離した位置で決め直してから確定する。
    if (session) {
      applyPointer(session, axisAccess.pointerPosition(upEvent));
      // 掴んだ項目はポインタに付いて動くので、離すと同じ項目の click が続けて届く。
      // 並び替えは選択を変えないので、その 1 回だけ握り潰す。
      suppressNextClick();
    }
    const targetIndex = session?.targetIndex;
    const fromIndex = session?.fromIndex;
    stop();
    if (targetIndex === undefined || fromIndex === undefined || targetIndex === fromIndex) {
      return;
    }
    onReorder(moveItem(itemIds, fromIndex, targetIndex), itemId);
  };

  window.addEventListener("pointermove", handlePointerMove);
  window.addEventListener("pointerup", handlePointerUp);
  window.addEventListener("pointercancel", stop);
  return stop;
}

function computeNextView(
  previous: DragView | null,
  session: DragSession,
  itemId: string,
  offset: number,
): DragView {
  if (previous && previous.offset === offset && previous.targetIndex === session.targetIndex) {
    return previous;
  }
  return {
    axis: session.axis,
    itemIds: session.itemIds,
    itemId,
    fromIndex: session.fromIndex,
    targetIndex: session.targetIndex,
    offset,
    slotSize: session.slotSize,
  };
}

function suppressNextClick(): void {
  const swallowClick = (clickEvent: MouseEvent): void => {
    clickEvent.stopPropagation();
    window.removeEventListener("click", swallowClick, true);
  };
  window.addEventListener("click", swallowClick, true);
  // ポインタを離した先が別の要素なら click は来ない。次のタスクまで待って外し、
  // 後から来る普通の click を巻き込まないようにする。
  setTimeout(() => window.removeEventListener("click", swallowClick, true), 0);
}

// ドラッグ中の、項目を包む要素の状態。掴んでいる項目は dragging、どく側は shift。
function getItemDragState(view: DragView | null, itemId: string): "dragging" | "shift" | undefined {
  if (!view) {
    return undefined;
  }
  return itemId === view.itemId ? "dragging" : "shift";
}

function buildItemDragStyle(view: DragView | null, itemId: string): CSSProperties | undefined {
  if (!view) {
    return undefined;
  }
  if (itemId === view.itemId) {
    return { transform: view.axis.translate(view.offset) };
  }
  const index = view.itemIds.indexOf(itemId);
  if (index < 0) {
    return undefined;
  }
  return { transform: view.axis.translate(computeItemShift(view, index)) };
}

// 掴んだ項目が抜けた場所と落ちる場所の間にある項目だけが 1 スロット分ずれる。
function computeItemShift(view: DragView, index: number): number {
  if (view.fromIndex < index && index <= view.targetIndex) {
    return -view.slotSize;
  }
  if (view.targetIndex <= index && index < view.fromIndex) {
    return view.slotSize;
  }
  return 0;
}

function findScrollContainer(element: HTMLElement, axis: AxisAccess): HTMLElement | null {
  for (let current = element.parentElement; current; current = current.parentElement) {
    const overflow = getComputedStyle(current)[axis.overflowProperty];
    if (overflow === "auto" || overflow === "scroll" || overflow === "overlay") {
      return current;
    }
  }
  return null;
}

function startSession(
  axis: AxisAccess,
  elementsById: ReadonlyMap<string, HTMLElement>,
  itemIds: readonly string[],
  itemId: string,
  startPosition: number,
): DragSession | null {
  const fromIndex = itemIds.indexOf(itemId);
  if (fromIndex < 0 || itemIds.length < 2) {
    return null;
  }
  const draggedElement = elementsById.get(itemId);
  if (!draggedElement) {
    return null;
  }
  const scrollContainer = findScrollContainer(draggedElement, axis);
  const containerRect = scrollContainer?.getBoundingClientRect() ?? null;
  const containerStart = containerRect ? axis.rectStart(containerRect) : 0;
  const containerEnd = containerRect ? axis.rectEnd(containerRect) : 0;
  const scroll = scrollContainer ? axis.scroll(scrollContainer) : 0;
  const metrics: ReorderItemMetrics[] = [];
  for (const id of itemIds) {
    const element = elementsById.get(id);
    if (!element) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    metrics.push({
      start: axis.rectStart(rect) - containerStart + scroll,
      size: axis.rectSize(rect),
    });
  }

  const dragged = metrics[fromIndex];
  const first = metrics[0];
  const last = metrics[metrics.length - 1];
  return {
    axis,
    itemIds,
    metrics,
    fromIndex,
    slotSize: computeSlotSize(metrics, fromIndex),
    // 掴んだ項目は自分の入れ物から出られない。
    minOffset: first.start - dragged.start,
    maxOffset: last.start + last.size - dragged.size - dragged.start,
    scrollContainer,
    containerStart,
    containerEnd,
    startContentPosition: startPosition - containerStart + scroll,
    pointerPosition: startPosition,
    targetIndex: fromIndex,
    frameId: 0,
  };
}

// 掴んだ項目を抜くと詰まる幅。隣との隙間を含むので、項目の大きさがばらばらでも
// 間にある項目はどれもちょうどこの分だけずれる。
function computeSlotSize(metrics: readonly ReorderItemMetrics[], fromIndex: number): number {
  const dragged = metrics[fromIndex];
  const next = metrics[fromIndex + 1];
  if (next) {
    return next.start - dragged.start;
  }
  const previous = metrics[fromIndex - 1];
  return dragged.start + dragged.size - (previous.start + previous.size);
}

function computeDragOffset(session: DragSession): number {
  const scroll = session.scrollContainer ? session.axis.scroll(session.scrollContainer) : 0;
  const pointerContentPosition = session.pointerPosition - session.containerStart + scroll;
  return clamp(
    pointerContentPosition - session.startContentPosition,
    session.minOffset,
    session.maxOffset,
  );
}

// 落ちる位置 = 掴んだ項目より手前に来る項目の数。基準は「掴んだ項目を抜いた後」の
// 各項目の中心で、掴んだ項目が抜けた分 (index が後ろなら 1 スロット) だけ詰めて考える。
// 比較する位置はその中心から半スロット後ろ = 「その項目の前に置く」場合と「後ろに置く」
// 場合のちょうど中間なので、半スロット動かすたびに 1 つずつ入れ替わる。基準側は
// ドラッグ中ずっと動かないため、境界で行ったり来たりするちらつきも起きない。
function resolveTargetIndex(
  metrics: readonly ReorderItemMetrics[],
  fromIndex: number,
  slotSize: number,
  offset: number,
): number {
  const dragged = metrics[fromIndex];
  const draggedCenter = dragged.start + dragged.size / 2 + offset;
  let targetIndex = 0;
  for (const [index, item] of metrics.entries()) {
    if (index === fromIndex) {
      continue;
    }
    const center = item.start + item.size / 2 - (index > fromIndex ? slotSize : 0);
    if (center + slotSize / 2 < draggedCenter) {
      targetIndex += 1;
    }
  }
  return targetIndex;
}

function autoScroll(session: DragSession, offset: number): void {
  const container = session.scrollContainer;
  if (!container) {
    return;
  }
  const maxScroll = session.axis.maxScroll(container);
  if (maxScroll <= 0) {
    return;
  }
  const distanceFromStart = session.pointerPosition - session.containerStart;
  const distanceFromEnd = session.containerEnd - session.pointerPosition;
  const scroll = session.axis.scroll(container);
  // 掴んだ項目がその方向の端に達していたら、行き止まりなのでスクロールもしない。
  if (distanceFromStart < AUTO_SCROLL_ZONE_PX && offset > session.minOffset) {
    session.axis.setScroll(
      container,
      Math.max(0, scroll - computeAutoScrollSpeed(distanceFromStart)),
    );
    return;
  }
  if (distanceFromEnd < AUTO_SCROLL_ZONE_PX && offset < session.maxOffset) {
    session.axis.setScroll(
      container,
      Math.min(maxScroll, scroll + computeAutoScrollSpeed(distanceFromEnd)),
    );
  }
}

function computeAutoScrollSpeed(distance: number): number {
  return (
    AUTO_SCROLL_MAX_SPEED_PX * clamp((AUTO_SCROLL_ZONE_PX - distance) / AUTO_SCROLL_ZONE_PX, 0, 1)
  );
}

function moveItem(itemIds: readonly string[], fromIndex: number, toIndex: number): string[] {
  const next = [...itemIds];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}
