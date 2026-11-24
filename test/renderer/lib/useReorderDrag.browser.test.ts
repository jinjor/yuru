import { act, createElement as h, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";

import { useReorderDrag } from "../../../src/renderer/lib/useReorderDrag.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface ReorderListProps {
  sizes: number[];
  onReorder: (itemIds: string[]) => void;
}

// 縦に 10px 間隔で並ぶ項目 a, b, c, ...。大きさは sizes。
function ReorderList({ sizes, onReorder }: ReorderListProps) {
  const itemIds = sizes.map((_, index) => String.fromCharCode("a".charCodeAt(0) + index));
  const containerRef = useRef<HTMLDivElement>(null);
  const reorderDrag = useReorderDrag({ itemIds, containerRef, onReorder });
  return h(
    "div",
    {
      ref: containerRef,
      style: { display: "flex", flexDirection: "column", gap: "10px", width: "200px" },
    },
    itemIds.map((itemId, index) =>
      h(
        "div",
        {
          key: itemId,
          "data-reorder-id": itemId,
          style: { height: `${sizes[index]}px`, flexShrink: 0, ...reorderDrag.itemStyle(itemId) },
          onPointerDown: (event) => reorderDrag.onItemPointerDown(itemId, event),
        },
        itemId,
      ),
    ),
  );
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
});

// 並び替えて離すたびに、並び替え後の ID を返す配列。
async function renderList(sizes = [50, 50, 50, 50]): Promise<string[][]> {
  const reorders: string[][] = [];
  const listHost = document.createElement("div");
  document.body.append(listHost);
  const listRoot = createRoot(listHost);
  host = listHost;
  root = listRoot;
  await act(() => {
    listRoot.render(h(ReorderList, { sizes, onReorder: (itemIds) => reorders.push(itemIds) }));
  });
  return reorders;
}

function itemElement(itemId: string): HTMLElement {
  const element = host?.querySelector<HTMLElement>(`[data-reorder-id="${itemId}"]`);
  if (!element) {
    throw new Error(`No item ${itemId}`);
  }
  return element;
}

// itemId の中央を掴んで縦に distance px 動かし、離す。離す前に whileDragging を呼ぶ。
async function drag(itemId: string, distance: number, whileDragging?: () => void): Promise<void> {
  const element = itemElement(itemId);
  const rect = element.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const pointer = (clientY: number): PointerEventInit => ({
    bubbles: true,
    button: 0,
    pointerId: 1,
    isPrimary: true,
    clientX: x,
    clientY,
  });
  await act(() => {
    element.dispatchEvent(new PointerEvent("pointerdown", pointer(y)));
  });
  await act(() => {
    window.dispatchEvent(new PointerEvent("pointermove", pointer(y + distance)));
  });
  whileDragging?.();
  await act(() => {
    window.dispatchEvent(new PointerEvent("pointerup", pointer(y + distance)));
  });
}

test("どく項目は、隣との隙間を含む 1 スロット分ずれる", async () => {
  await renderList();
  await drag("a", 31, () => {
    expect(itemElement("b").style.transform).toBe("translateY(-60px)");
  });
  // 末尾の項目のスロットは、1 つ前との隙間から求める。
  await drag("d", -31, () => {
    expect(itemElement("c").style.transform).toBe("translateY(60px)");
  });
});

test("末尾の項目が小さければ、スロットもその分だけ小さい", async () => {
  await renderList([50, 30]);
  await drag("b", -31, () => {
    expect(itemElement("a").style.transform).toBe("translateY(40px)");
  });
});

test("ほとんど動かさずに離したら並びは変わらない", async () => {
  const reorders = await renderList();
  await drag("b", 5);
  expect(reorders).toEqual([]);
});

test("半スロット動かすたびに 1 つずつ入れ替わる", async () => {
  const reorders = await renderList();
  // 下へ 29px: 半スロット (30px) に届かないので元のまま。
  await drag("a", 29);
  expect(reorders).toEqual([]);
  // 下へ 31px: 1 つ後ろへ。以降も半スロットではなく 1 スロットごとに 1 つずつ進む。
  await drag("a", 31);
  await drag("a", 89);
  await drag("a", 91);
  // 上へ 31px: 1 つ前へ。29px では元のまま。
  await drag("b", -31);
  await drag("b", -29);
  expect(reorders).toEqual([
    ["b", "a", "c", "d"],
    ["b", "a", "c", "d"],
    ["b", "c", "a", "d"],
    ["b", "a", "c", "d"],
  ]);
});

test("端まで動かすと端へ入れ直す", async () => {
  const reorders = await renderList();
  await drag("a", 180);
  await drag("d", -180);
  expect(reorders).toEqual([
    ["b", "c", "d", "a"],
    ["d", "a", "b", "c"],
  ]);
});

test("大きさがばらばらでも、掴んだ項目のスロットを単位に入れ替わる", async () => {
  // 大きさ 50 / 20 / 80 の 3 つ。掴むのは先頭 (スロットの大きさは 60)。
  const reorders = await renderList([50, 20, 80]);
  await drag("a", 14);
  expect(reorders).toEqual([]);
  await drag("a", 16);
  await drag("a", 74);
  await drag("a", 76);
  expect(reorders).toEqual([
    ["b", "a", "c"],
    ["b", "a", "c"],
    ["b", "c", "a"],
  ]);
});
