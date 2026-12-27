interface NamedComponentType {
  (...args: never[]): unknown;
  displayName?: unknown;
}

interface TopicViewFiberProps {
  topicId?: unknown;
}

interface ReactFiber {
  tag: number;
  flags: number;
  type: NamedComponentType | null;
  memoizedProps: TopicViewFiberProps | null;
  child: ReactFiber | null;
  sibling: ReactFiber | null;
  alternate: ReactFiber | null;
}

interface ReactFiberRoot {
  current: ReactFiber | null;
}

export interface RenderCounts {
  commits: number;
  renders: number;
}

interface ReactDevToolsHook {
  isDisabled?: boolean;
  supportsFiber: boolean;
  inject: () => number;
  onCommitFiberRoot: (_id: number, root: ReactFiberRoot) => void;
}

const PERFORMED_WORK_FLAG = 1;
const RENDERED_COMPONENT_TAGS = new Set([0, 1, 11, 15]);

function recordTopicViewRender(fiber: ReactFiber): void {
  if (typeof fiber.type !== "function" || fiber.type.displayName !== "TopicView") {
    return;
  }
  const topicId = fiber.memoizedProps?.topicId;
  if (typeof topicId !== "string") {
    return;
  }
  window.__yuruTopicViewRenderCounts ??= {};
  window.__yuruTopicViewRenderCounts[topicId] =
    (window.__yuruTopicViewRenderCounts[topicId] ?? 0) + 1;
}

function countRenderedComponents(fiber: ReactFiber | null): number {
  if (!fiber) {
    return 0;
  }
  const performedWork =
    RENDERED_COMPONENT_TAGS.has(fiber.tag) && (fiber.flags & PERFORMED_WORK_FLAG) !== 0;
  if (performedWork) {
    recordTopicViewRender(fiber);
  }
  let count = performedWork ? 1 : 0;
  if (fiber.child && fiber.child !== fiber.alternate?.child) {
    let child: ReactFiber | null = fiber.child;
    while (child) {
      count += countRenderedComponents(child);
      child = child.sibling;
    }
  }
  return count;
}

function installRenderCountHook(): void {
  if (!window.__yuruMeasureRenders) {
    return;
  }
  const counts: RenderCounts = { commits: 0, renders: 0 };
  window.__yuruRenderCounts = counts;
  const existing = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (existing) {
    return;
  }
  const hook: ReactDevToolsHook = {
    supportsFiber: true,
    inject: () => 1,
    onCommitFiberRoot: (_id, root) => {
      counts.commits += 1;
      counts.renders += countRenderedComponents(root.current);
    },
  };
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
}

installRenderCountHook();
