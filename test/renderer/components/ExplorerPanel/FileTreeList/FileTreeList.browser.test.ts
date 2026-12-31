import { Activity, act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileTreeNode } from "../../../../../src/shared/worktree-files.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface ActiveWatch {
  topic: string;
  params: unknown[];
  listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void;
  stopped: boolean;
}

const watches: ActiveWatch[] = [];

vi.mock("../../../../../src/renderer/lib/ipc.ts", () => ({
  watch: (
    topic: string,
    params: unknown[],
    listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void,
  ) => {
    const entry: ActiveWatch = { topic, params, listener, stopped: false };
    watches.push(entry);
    return {
      stop: () => {
        entry.stopped = true;
      },
    };
  },
}));

const { FileTreeList } = await import("../../../../../src/renderer/components/ExplorerPanel/FileTreeList/FileTreeList.tsx");

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function latestWatch(topic: string): ActiveWatch {
  const entry = [...watches].reverse().find((item) => item.topic === topic && !item.stopped);
  if (!entry) {
    throw new Error(`No active watch for ${topic}`);
  }
  return entry;
}

function makeFiles(count: number): FileTreeNode[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `file-${index}`,
    name: `file-${index}.ts`,
    path: `file-${index}.ts`,
    kind: "file",
    children: [],
  }));
}

function renderTree(mode: "visible" | "hidden") {
  return h(Activity, {
    mode,
    children: h(FileTreeList, {
      renderHeader: () => null,
      height: 240,
      label: "Files",
      rootPath: "/repo",
      getRowOptions: (node) => ({
        absolutePath: `/repo/${node.path}`,
        isSelected: false,
        onContextMenu: () => {},
        onFileClick: () => {},
        pastePath: node.path,
      }),
      selectedPath: null,
    }),
  });
}

beforeEach(() => {
  watches.length = 0;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

test("FileTreeList は初回読み込み中は Loading を出し、Activity 復帰の再購読中は既存行とスクロール位置を保つ", async () => {
  const activeRoot = root;
  const activeHost = host;
  expect(activeRoot).not.toBeNull();
  expect(activeHost).not.toBeNull();

  await act(async () => {
    activeRoot?.render(renderTree("visible"));
  });
  expect(activeHost?.textContent).toContain("Loading files...");

  const files = makeFiles(120);
  await act(async () => {
    latestWatch("worktreeFiles:directory").listener({ kind: "value", value: files });
  });
  const tree = activeHost?.querySelector('[role="tree"]');
  expect(tree).not.toBeNull();
  if (!(tree instanceof HTMLElement)) {
    throw new Error("Tree element not found");
  }
  // テスト環境では CSS モジュール適用後も確実にスクロール可能にする。
  tree.style.overflowY = "auto";
  tree.scrollTop = 800;
  expect(tree.scrollTop).toBe(800);

  // Activity で隠して戻すと再購読で loading が立つが、既存行とスクロール位置は維持される。
  await act(async () => {
    activeRoot?.render(renderTree("hidden"));
  });
  await act(async () => {
    activeRoot?.render(renderTree("visible"));
  });
  expect(activeHost?.textContent).not.toContain("Loading files...");
  expect(tree.scrollTop).toBe(800);

  // 再購読の応答で空になったら No files に切り替わる。
  await act(async () => {
    latestWatch("worktreeFiles:directory").listener({ kind: "value", value: [] });
  });
  expect(activeHost?.textContent).toContain("No files");
});
