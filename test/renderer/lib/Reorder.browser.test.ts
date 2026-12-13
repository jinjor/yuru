import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";

import {
  ReorderGroup,
  ReorderHandle,
  ReorderIgnore,
  ReorderItem,
} from "../../../src/renderer/lib/Reorder.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface ReorderListProps {
  sizes: number[];
  onReorder: (itemIds: string[]) => void;
  withHandle?: boolean;
}

// 縦に 10px 間隔で並ぶ項目 a, b, c, ...。大きさは sizes。
function ReorderList({ sizes, onReorder, withHandle = false }: ReorderListProps) {
  const itemIds = sizes.map((_, index) => String.fromCharCode("a".charCodeAt(0) + index));
  return h(ReorderGroup, {
    itemIds,
    onReorder,
    children: h(
      "div",
      {
        style: { display: "flex", flexDirection: "column", gap: "10px", width: "200px" },
      },
      itemIds.map((itemId, index) =>
        h(ReorderItem, {
          key: itemId,
          id: itemId,
          children: withHandle
            ? h(
                "div",
                {
                  "data-item-id": itemId,
                  style: { height: `${sizes[index]}px`, display: "flex", flexDirection: "column" },
                },
                h(ReorderHandle, {
                  children: h(
                    "div",
                    { "data-handle-id": itemId, style: { height: "20px" } },
                    h(ReorderIgnore, {
                      children: h("button", { type: "button", "data-ignore-id": itemId }, "x"),
                    }),
                  ),
                }),
                h("div", { "data-body-id": itemId, style: { flex: 1 } }, itemId),
              )
            : h(
                "div",
                {
                  "data-item-id": itemId,
                  style: { height: `${sizes[index]}px`, flexShrink: 0 },
                },
                itemId,
              ),
        }),
      ),
    ),
  });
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
async function renderList(sizes = [50, 50, 50, 50], withHandle = false): Promise<string[][]> {
  const reorders: string[][] = [];
  const listHost = document.createElement("div");
  document.body.append(listHost);
  const listRoot = createRoot(listHost);
  host = listHost;
  root = listRoot;
  await act(() => {
    listRoot.render(
      h(ReorderList, { sizes, withHandle, onReorder: (itemIds) => reorders.push(itemIds) }),
    );
  });
  return reorders;
}

function itemElement(itemId: string): HTMLElement {
  const inner = host?.querySelector<HTMLElement>(`[data-item-id="${itemId}"]`);
  // ReorderItem が中身を包む要素。ずらす transform はここに付く。
  const wrapper = inner?.parentElement;
  if (!wrapper) {
    throw new Error(`No item ${itemId}`);
  }
  return wrapper;
}

// element の中央を掴んで縦に distance px 動かし、離す。離す前に whileDragging を呼ぶ。
async function dragElement(
  element: HTMLElement,
  distance: number,
  whileDragging?: () => void,
): Promise<void> {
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

function drag(itemId: string, distance: number, whileDragging?: () => void): Promise<void> {
  return dragElement(itemElement(itemId), distance, whileDragging);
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

test("ReorderHandle がある項目はハンドルからのみドラッグでき、ReorderIgnore はドラッグを始めない", async () => {
  const reorders = await renderList([50, 50], true);
  const body = host!.querySelector<HTMLElement>('[data-body-id="a"]')!;
  const ignored = host!.querySelector<HTMLElement>('[data-ignore-id="a"]')!;
  const handle = host!.querySelector<HTMLElement>('[data-handle-id="a"]')!;

  await dragElement(body, 60);
  await dragElement(ignored, 60);
  expect(reorders).toEqual([]);

  await dragElement(handle, 60);
  expect(reorders).toEqual([["b", "a"]]);
});

test("スクロールする祖先が途中にある場合も、そのスクロール量を踏まえて並び替えできる", async () => {
  const reorders: string[][] = [];
  const listHost = document.createElement("div");
  document.body.append(listHost);
  const listRoot = createRoot(listHost);
  host = listHost;
  root = listRoot;
  const itemIds = ["a", "b", "c", "d", "e"];
  await act(() => {
    listRoot.render(
      h(
        "div",
        {
          "data-scroll-box": "",
          style: { height: "130px", overflowY: "auto", width: "200px" },
        },
        h(ReorderGroup, {
          itemIds,
          onReorder: (next) => reorders.push(next),
          children: h(
            "div",
            { style: { display: "flex", flexDirection: "column", gap: "10px" } },
            itemIds.map((itemId) =>
              h(ReorderItem, {
                key: itemId,
                id: itemId,
                children: h("div", { "data-item-id": itemId, style: { height: "50px" } }, itemId),
              }),
            ),
          ),
        }),
      ),
    );
  });
  const scrollBox = listHost.querySelector<HTMLElement>("[data-scroll-box]")!;
  scrollBox.scrollTop = 60;
  await drag("b", 60);
  expect(reorders).toEqual([["a", "c", "b", "d", "e"]]);
});
