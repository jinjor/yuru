import { Activity, act, createElement as h } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileReviewState } from "../../../src/shared/review.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

interface ActiveWatch {
  channel: string;
  params: unknown[];
  listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void;
  stopped: boolean;
}

const watches: ActiveWatch[] = [];

vi.mock("../../../src/renderer/lib/ipc.ts", () => ({
  watch: (
    channel: string,
    params: unknown[],
    listener: (event: { kind: "value"; value: unknown } | { kind: "failed" }) => void,
  ) => {
    const entry: ActiveWatch = { channel, params, listener, stopped: false };
    watches.push(entry);
    return {
      stop: () => {
        entry.stopped = true;
      },
    };
  },
}));

const { useLive, useLiveWhile } = await import("../../../src/renderer/lib/useLive.ts");

let root: Root | null = null;
let host: HTMLDivElement | null = null;

function latestWatch(channel: string): ActiveWatch {
  const entry = [...watches].reverse().find((item) => item.channel === channel && !item.stopped);
  if (!entry) {
    throw new Error(`No active watch for ${channel}`);
  }
  return entry;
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

test("useLive は params が変わった直後の最初の描画から loading: true を返し、初回失敗で古い値を捨てる", async () => {
  const activeRoot = root!;
  const renders: { path: string; loading: boolean; failed: boolean; baseBranch?: string }[] = [];

  function Probe({ path }: { path: string }) {
    const live = useLive("review:file", "wt-1", path, "committed");
    renders.push({
      path,
      loading: live.loading,
      failed: live.failed,
      baseBranch: live.value?.baseBranch,
    });
    return null;
  }

  await act(async () => {
    activeRoot.render(h(Probe, { path: "a.ts" }));
  });
  const valueA: FileReviewState = { baseBranch: "main", reviewable: true, reviewed: false };
  await act(async () => {
    latestWatch("review:file").listener({ kind: "value", value: valueA });
  });

  renders.length = 0;
  await act(async () => {
    activeRoot.render(h(Probe, { path: "b.ts" }));
  });
  expect(renders[0]).toEqual({ path: "b.ts", loading: true, failed: false, baseBranch: "main" });
  expect(renders.every((entry) => entry.loading)).toBe(true);

  await act(async () => {
    latestWatch("review:file").listener({ kind: "failed" });
  });
  expect(renders.at(-1)).toEqual({
    path: "b.ts",
    loading: false,
    failed: true,
    baseBranch: undefined,
  });
});

test("useLive は Activity で隠れて戻ったとき、前の値を保ったまま loading: true から再購読する", async () => {
  const activeRoot = root!;
  const renders: { loading: boolean; baseBranch?: string }[] = [];

  function Probe() {
    const live = useLive("review:file", "wt-1", "a.ts", "committed");
    renders.push({ loading: live.loading, baseBranch: live.value?.baseBranch });
    return null;
  }

  await act(async () => {
    activeRoot.render(h(Activity, { mode: "visible", children: h(Probe) }));
  });
  await act(async () => {
    latestWatch("review:file").listener({
      kind: "value",
      value: { baseBranch: "main", reviewable: true, reviewed: false } satisfies FileReviewState,
    });
  });
  expect(renders.at(-1)).toEqual({ loading: false, baseBranch: "main" });

  await act(async () => {
    activeRoot.render(h(Activity, { mode: "hidden", children: h(Probe) }));
  });
  expect(watches[0].stopped).toBe(true);

  renders.length = 0;
  await act(async () => {
    activeRoot.render(h(Activity, { mode: "visible", children: h(Probe) }));
  });
  expect(renders[0]).toEqual({ loading: true, baseBranch: "main" });

  await act(async () => {
    latestWatch("review:file").listener({
      kind: "value",
      value: { baseBranch: "develop", reviewable: true, reviewed: true } satisfies FileReviewState,
    });
  });
  expect(renders.at(-1)).toEqual({ loading: false, baseBranch: "develop" });
});

test("useLiveWhile は enabled が false になると古い値を捨て、再度 true になっても前の値を出さない", async () => {
  const activeRoot = root!;
  const renders: { enabled: boolean; loading: boolean; failed: boolean; baseBranch?: string }[] =
    [];

  function Probe({ enabled }: { enabled: boolean }) {
    const live = useLiveWhile(enabled, "review:file", "wt-1", "a.ts", "committed");
    renders.push({
      enabled,
      loading: live.loading,
      failed: live.failed,
      baseBranch: live.value?.baseBranch,
    });
    return null;
  }

  await act(async () => {
    activeRoot.render(h(Probe, { enabled: false }));
  });
  expect(watches).toHaveLength(0);
  expect(renders.at(-1)).toEqual({
    enabled: false,
    loading: true,
    failed: false,
    baseBranch: undefined,
  });

  await act(async () => {
    activeRoot.render(h(Probe, { enabled: true }));
  });
  await act(async () => {
    latestWatch("review:file").listener({
      kind: "value",
      value: { baseBranch: "main", reviewable: true, reviewed: false } satisfies FileReviewState,
    });
  });
  expect(renders.at(-1)).toEqual({
    enabled: true,
    loading: false,
    failed: false,
    baseBranch: "main",
  });

  renders.length = 0;
  await act(async () => {
    activeRoot.render(h(Probe, { enabled: false }));
  });
  expect(renders[0]).toEqual({
    enabled: false,
    loading: true,
    failed: false,
    baseBranch: undefined,
  });
  expect(watches[0].stopped).toBe(true);

  renders.length = 0;
  await act(async () => {
    activeRoot.render(h(Probe, { enabled: true }));
  });
  expect(renders[0]).toEqual({
    enabled: true,
    loading: true,
    failed: false,
    baseBranch: undefined,
  });

  await act(async () => {
    latestWatch("review:file").listener({ kind: "failed" });
  });
  expect(renders.at(-1)).toEqual({
    enabled: true,
    loading: false,
    failed: true,
    baseBranch: undefined,
  });
});

test("useLiveWhile は params 変更や Activity 再表示の最初の描画から前の値を残さず loading に戻る", async () => {
  const activeRoot = root!;
  const renders: { path: string; loading: boolean; baseBranch?: string }[] = [];

  function Probe({ path }: { path: string }) {
    const live = useLiveWhile(true, "review:file", "wt-1", path, "committed");
    renders.push({ path, loading: live.loading, baseBranch: live.value?.baseBranch });
    return null;
  }

  await act(async () => {
    activeRoot.render(h(Activity, { mode: "visible", children: h(Probe, { path: "a.ts" }) }));
  });
  await act(async () => {
    latestWatch("review:file").listener({
      kind: "value",
      value: { baseBranch: "main", reviewable: true, reviewed: false } satisfies FileReviewState,
    });
  });
  expect(renders.at(-1)).toEqual({ path: "a.ts", loading: false, baseBranch: "main" });

  renders.length = 0;
  await act(async () => {
    activeRoot.render(h(Activity, { mode: "visible", children: h(Probe, { path: "b.ts" }) }));
  });
  expect(renders[0]).toEqual({ path: "b.ts", loading: true, baseBranch: undefined });

  await act(async () => {
    latestWatch("review:file").listener({
      kind: "value",
      value: { baseBranch: "develop", reviewable: true, reviewed: false } satisfies FileReviewState,
    });
  });
  expect(renders.at(-1)).toEqual({ path: "b.ts", loading: false, baseBranch: "develop" });

  await act(async () => {
    activeRoot.render(h(Activity, { mode: "hidden", children: h(Probe, { path: "b.ts" }) }));
  });
  renders.length = 0;
  await act(async () => {
    activeRoot.render(h(Activity, { mode: "visible", children: h(Probe, { path: "b.ts" }) }));
  });
  expect(renders[0]).toEqual({ path: "b.ts", loading: true, baseBranch: undefined });
});

test("useLive と useLiveWhile は状態が変わらない再描画では同じオブジェクト参照を返す", async () => {
  const activeRoot = root!;
  const liveRefs: unknown[] = [];
  const liveWhileRefs: unknown[] = [];

  function Probe({ tick }: { tick: number }) {
    void tick;
    liveRefs.push(useLive("review:file", "wt-1", "a.ts", "committed"));
    liveWhileRefs.push(useLiveWhile(false, "review:file", "wt-1", "a.ts", "committed"));
    return null;
  }

  await act(async () => {
    activeRoot.render(h(Probe, { tick: 1 }));
  });
  await act(async () => {
    activeRoot.render(h(Probe, { tick: 2 }));
  });
  expect(liveRefs[0]).toBe(liveRefs[1]);
  expect(liveWhileRefs[0]).toBe(liveWhileRefs[1]);

  await act(async () => {
    latestWatch("review:file").listener({
      kind: "value",
      value: { baseBranch: "main", reviewable: true, reviewed: false } satisfies FileReviewState,
    });
  });
  const loadedIndex = liveRefs.length - 1;
  await act(async () => {
    activeRoot.render(h(Probe, { tick: 3 }));
  });
  expect(liveRefs[loadedIndex]).toBe(liveRefs.at(-1));
});
