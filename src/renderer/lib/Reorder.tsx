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

const DRAG_THRESHOLD_PX = 4;
const AUTO_SCROLL_ZONE_PX = 28;
const AUTO_SCROLL_MAX_SPEED_PX = 14;

type ReorderAxis = "vertical" | "horizontal";

interface ReorderItemMetrics {
  start: number;
  size: number;
}

interface AxisAccess {
  overflowProperty: "overflowY" | "overflowX";
  getPointerPosition: (event: { clientX: number; clientY: number }) => number;
  getRectStart: (rect: DOMRect) => number;
  getRectSize: (rect: DOMRect) => number;
  getRectEnd: (rect: DOMRect) => number;
  getScroll: (container: HTMLElement) => number;
  setScroll: (container: HTMLElement, next: number) => void;
  getMaxScroll: (container: HTMLElement) => number;
  formatTranslate: (offset: number) => string;
}

const AXIS_ACCESS: Record<ReorderAxis, AxisAccess> = {
  vertical: {
    overflowProperty: "overflowY",
    getPointerPosition: (event) => event.clientY,
    getRectStart: (rect) => rect.top,
    getRectSize: (rect) => rect.height,
    getRectEnd: (rect) => rect.bottom,
    getScroll: (container) => container.scrollTop,
    setScroll: (container, next) => {
      container.scrollTop = next;
    },
    getMaxScroll: (container) => container.scrollHeight - container.clientHeight,
    formatTranslate: (offset) => `translateY(${offset}px)`,
  },
  horizontal: {
    overflowProperty: "overflowX",
    getPointerPosition: (event) => event.clientX,
    getRectStart: (rect) => rect.left,
    getRectSize: (rect) => rect.width,
    getRectEnd: (rect) => rect.right,
    getScroll: (container) => container.scrollLeft,
    setScroll: (container, next) => {
      container.scrollLeft = next;
    },
    getMaxScroll: (container) => container.scrollWidth - container.clientWidth,
    formatTranslate: (offset) => `translateX(${offset}px)`,
  },
};

interface DragSession {
  axis: AxisAccess;
  itemIds: readonly string[];
  metrics: ReorderItemMetrics[];
  fromIndex: number;
  slotSize: number;
  minOffset: number;
  maxOffset: number;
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
  itemIds: readonly string[];
  axis?: ReorderAxis;
  onReorder: (itemIds: string[], movedItemId: string) => void;
  children: ReactNode;
}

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
  draggingClassName?: string;
}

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
  const startPosition = axisAccess.getPointerPosition(startEvent);
  let session: DragSession | null = null;
  let uncover: (() => void) | null = null;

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
    scrollAutomatically(session, computeDragOffset(session));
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
      applyPointer(session, axisAccess.getPointerPosition(moveEvent));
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
    applyPointer(started, axisAccess.getPointerPosition(moveEvent));
    step();
  };

  const handlePointerUp = (upEvent: PointerEvent): void => {
    if (session) {
      applyPointer(session, axisAccess.getPointerPosition(upEvent));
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
  setTimeout(() => window.removeEventListener("click", swallowClick, true), 0);
}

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
    return { transform: view.axis.formatTranslate(view.offset) };
  }
  const index = view.itemIds.indexOf(itemId);
  if (index < 0) {
    return undefined;
  }
  return { transform: view.axis.formatTranslate(computeItemShift(view, index)) };
}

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
  const containerStart = containerRect ? axis.getRectStart(containerRect) : 0;
  const containerEnd = containerRect ? axis.getRectEnd(containerRect) : 0;
  const scroll = scrollContainer ? axis.getScroll(scrollContainer) : 0;
  const metrics: ReorderItemMetrics[] = [];
  for (const id of itemIds) {
    const element = elementsById.get(id);
    if (!element) {
      return null;
    }
    const rect = element.getBoundingClientRect();
    metrics.push({
      start: axis.getRectStart(rect) - containerStart + scroll,
      size: axis.getRectSize(rect),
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
  const scroll = session.scrollContainer ? session.axis.getScroll(session.scrollContainer) : 0;
  const pointerContentPosition = session.pointerPosition - session.containerStart + scroll;
  return clamp(
    pointerContentPosition - session.startContentPosition,
    session.minOffset,
    session.maxOffset,
  );
}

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

function scrollAutomatically(session: DragSession, offset: number): void {
  const container = session.scrollContainer;
  if (!container) {
    return;
  }
  const maxScroll = session.axis.getMaxScroll(container);
  if (maxScroll <= 0) {
    return;
  }
  const distanceFromStart = session.pointerPosition - session.containerStart;
  const distanceFromEnd = session.containerEnd - session.pointerPosition;
  const scroll = session.axis.getScroll(container);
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
