import { act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PreviewDiffDocument } from "../../../../../src/shared/preview.ts";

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

const { ImagePreview } = await import("../../../../../src/renderer/components/CodePanel/ImagePreview/ImagePreview.tsx");

interface PendingImageLoad {
  src: string;
  complete: (width: number, height: number) => void;
}

const originalImage = globalThis.Image;
let pendingImageLoads: PendingImageLoad[] = [];
let root: Root | null = null;
let host: HTMLDivElement | null = null;

class FakeImage {
  naturalWidth = 0;
  naturalHeight = 0;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;

  set src(url: string) {
    pendingImageLoads.push({
      src: url,
      complete: (width, height) => {
        this.naturalWidth = width;
        this.naturalHeight = height;
        this.onload?.();
      },
    });
  }
}

function makeImageDoc(filePath: string, contentId: string): PreviewDiffDocument {
  return {
    path: filePath,
    original: null,
    current: {
      absolutePath: filePath,
      byteLength: 128,
      contentId,
    },
  };
}

function latestWatch(topic: string): ActiveWatch {
  const entry = [...watches].reverse().find((item) => item.topic === topic && !item.stopped);
  if (!entry) {
    throw new Error(`No active watch for ${topic}`);
  }
  return entry;
}

beforeEach(() => {
  watches.length = 0;
  pendingImageLoads = [];
  globalThis.Image = FakeImage as unknown as typeof Image;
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
  globalThis.Image = originalImage;
});

test("画像ファイルや scope を切り替えても、前の画像が新しい選択の画像として表示されない", async () => {
  const activeRoot = root!;
  const activeHost = host!;

  await act(async () => {
    activeRoot.render(h(ImagePreview, { worktreeId: "wt-1", path: "a.png" }));
  });
  expect(activeHost.textContent).toContain("Loading image…");

  await act(async () => {
    latestWatch("preview:mediaDocument").listener({
      kind: "value",
      value: makeImageDoc("/repo/a.png", "a1"),
    });
  });
  expect(pendingImageLoads.length).toBe(1);
  expect(pendingImageLoads[0].src).toContain("v=a1");

  await act(async () => {
    pendingImageLoads[0].complete(100, 80);
  });
  expect(activeHost.querySelector("img")?.getAttribute("src")).toContain("v=a1");

  // key による再マウント無しで b.png へ切り替えても、a.png を b.png として測定・表示しない。
  await act(async () => {
    activeRoot.render(h(ImagePreview, { worktreeId: "wt-1", path: "b.png" }));
  });
  expect(activeHost.textContent).toContain("Loading image…");
  expect(activeHost.querySelector("img")).toBeNull();
  expect(pendingImageLoads.length).toBe(1);

  // b.png のメタデータが届いても、b.png のデコードが終わるまで Loading のまま保つ。
  await act(async () => {
    latestWatch("preview:mediaDocument").listener({
      kind: "value",
      value: makeImageDoc("/repo/b.png", "b1"),
    });
  });
  expect(pendingImageLoads.length).toBe(2);
  expect(pendingImageLoads[1].src).toContain("v=b1");
  expect(activeHost.textContent).toContain("Loading image…");
  expect(activeHost.querySelector("img")).toBeNull();

  await act(async () => {
    pendingImageLoads[1].complete(200, 120);
  });
  expect(activeHost.querySelector("img")?.getAttribute("src")).toContain("v=b1");

  // 同じファイルで scope だけ切り替えたときも同様に前の scope の画像を残さない。
  await act(async () => {
    activeRoot.render(h(ImagePreview, { worktreeId: "wt-1", path: "b.png", scope: "staged" }));
  });
  expect(activeHost.textContent).toContain("Loading image…");
  expect(activeHost.querySelector("img")).toBeNull();
  expect(pendingImageLoads.length).toBe(2);

  await act(async () => {
    latestWatch("preview:mediaDocument").listener({
      kind: "value",
      value: makeImageDoc("/repo/b.png", "b-staged"),
    });
  });
  expect(pendingImageLoads.length).toBe(3);
  expect(activeHost.textContent).toContain("Loading image…");
  expect(activeHost.querySelector("img")).toBeNull();

  await act(async () => {
    pendingImageLoads[2].complete(200, 120);
  });
  expect(activeHost.querySelector("img")?.getAttribute("src")).toContain("v=b-staged");
});

test("同じ購読の中で画像が更新されたときは、新しい画像の測定が終わるまで前の画像を出し続ける", async () => {
  const activeRoot = root!;
  const activeHost = host!;

  await act(async () => {
    activeRoot.render(h(ImagePreview, { worktreeId: "wt-1", path: "a.png" }));
  });
  const currentWatch = latestWatch("preview:mediaDocument");
  await act(async () => {
    currentWatch.listener({ kind: "value", value: makeImageDoc("/repo/a.png", "a1") });
  });
  await act(async () => {
    pendingImageLoads[0].complete(100, 80);
  });
  expect(activeHost.querySelector("img")?.getAttribute("src")).toContain("v=a1");

  await act(async () => {
    currentWatch.listener({ kind: "value", value: makeImageDoc("/repo/a.png", "a2") });
  });
  expect(pendingImageLoads.length).toBe(2);
  expect(activeHost.querySelector("img")?.getAttribute("src")).toContain("v=a1");

  await act(async () => {
    pendingImageLoads[1].complete(120, 90);
  });
  expect(activeHost.querySelector("img")?.getAttribute("src")).toContain("v=a2");
});
