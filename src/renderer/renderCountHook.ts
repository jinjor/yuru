interface ReactFiber {
  tag: number;
  flags: number;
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
// FunctionComponent (0), ClassComponent (1), ForwardRef (11), SimpleMemoComponent (15).
// MemoComponent (14) は内側の FunctionComponent (0) を包むため二重計上を避けて除外する。
const RENDERED_COMPONENT_TAGS = new Set([0, 1, 11, 15]);

function countRenderedComponents(fiber: ReactFiber | null): number {
  if (!fiber) {
    return 0;
  }
  let count =
    RENDERED_COMPONENT_TAGS.has(fiber.tag) && (fiber.flags & PERFORMED_WORK_FLAG) !== 0 ? 1 : 0;
  // child が前回 commit と同一参照なら、そのサブツリーは丸ごと bailout している。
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
