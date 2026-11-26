import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { Live } from "../../../src/main/app/live.ts";
import { Errors } from "../../../src/main/features/errors/errors.ts";
import type { TopicName } from "../../../src/shared/ipc.ts";

type LiveSources = ConstructorParameters<typeof Live>[0];

// Live は topic の値の中身を見ないので、テストでは値の型を問わない読み方を渡す。
interface TestTopicSource {
  load(...params: unknown[]): unknown;
  poll?: {
    intervalMs: number;
    whileFocused?: boolean;
    enabled?: (...params: unknown[]) => boolean;
  };
  attach?(params: unknown[], invalidate: () => void): () => unknown;
}
type TestSources = { [K in TopicName]?: TestTopicSource };

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

// テストで購読する topic の分だけ読み方を渡す。購読しない topic は読まれない。
function createLive(sources: TestSources, { refreshOnReturn = true } = {}) {
  const sent: [string, unknown][] = [];
  const live = new Live(
    sources as unknown as LiveSources,
    (subscriptionId, value) => sent.push([subscriptionId, value]),
    { refreshOnReturn },
    { errors: new Errors({ noticesChanged: () => {} }) },
  );
  return { live, sent };
}

function sentValues(sent: [string, unknown][]): unknown[] {
  return sent.map(([, value]) => value);
}

test("購読を始めると今の値を送り、値が変わったときだけ送り直す", async () => {
  let notices = ["a"];
  const { live, sent } = createLive({ errors: { load: () => notices } });

  live.subscribe("s1", "errors", []);
  await flush();
  void live.invalidate("errors");
  await flush();
  notices = ["a", "b"];
  void live.invalidate("errors");
  await flush();

  assert.deepEqual(sent, [
    ["s1", ["a"]],
    ["s1", ["a", "b"]],
  ]);
});

test("購読をやめた後は送らない", async () => {
  let notices = ["a"];
  const { live, sent } = createLive({ errors: { load: () => notices } });

  live.subscribe("s1", "errors", []);
  await flush();
  live.unsubscribe("s1");
  notices = ["b"];
  void live.invalidate("errors");
  await flush();

  assert.deepEqual(sent, [["s1", ["a"]]]);
});

test("間隔ごとの読み直しは画面が見えている間だけ行い、見えるようになったらすぐ読み直す", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let value = 1;
  const { live, sent } = createLive({
    errors: { load: () => [String(value)], poll: { intervalMs: 3000 } },
  });

  live.subscribe("s1", "errors", []);
  await flush();
  live.updateWindow({ visible: false });
  value = 2;
  vi.advanceTimersByTime(3000);
  await flush();
  assert.deepEqual(sentValues(sent), [["1"]]);

  live.updateWindow({ visible: true });
  await flush();
  live.unsubscribeAll();
  assert.deepEqual(sentValues(sent), [["1"], ["2"]]);
});

test("whileFocused なら、フォーカスがある間だけ間隔ごとに読み直す", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let value = 1;
  const { live, sent } = createLive(
    { errors: { load: () => [String(value)], poll: { intervalMs: 3000, whileFocused: true } } },
    { refreshOnReturn: false },
  );

  live.subscribe("s1", "errors", []);
  await flush();
  live.updateWindow({ focused: false });
  value = 2;
  vi.advanceTimersByTime(3000);
  await flush();
  // すぐに読み直す設定ではないので、フォーカスが戻っても次の予約を待つ。
  live.updateWindow({ focused: true });
  await flush();
  assert.deepEqual(sentValues(sent), [["1"]]);

  vi.advanceTimersByTime(3000);
  await flush();
  live.unsubscribeAll();
  assert.deepEqual(sentValues(sent), [["1"], ["2"]]);
});

test("フォーカスが戻ったらすぐ読み直し、状態が変わらない知らせでは読み直さない", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let value = 1;
  const { live, sent } = createLive({
    errors: { load: () => [String(value)], poll: { intervalMs: 3000 } },
  });

  live.subscribe("s1", "errors", []);
  await flush();
  value = 2;
  live.updateWindow({ focused: true, visible: true });
  await flush();
  assert.deepEqual(sentValues(sent), [["1"]]);

  live.updateWindow({ focused: false });
  live.updateWindow({ focused: true });
  await flush();
  live.unsubscribeAll();
  assert.deepEqual(sentValues(sent), [["1"], ["2"]]);
});

test("次の読み直しまでは、間隔と前回かかった時間の長い方だけ待つ", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let calls = 0;
  const { live } = createLive({
    errors: {
      load: () => {
        calls += 1;
        return new Promise((resolve) => setTimeout(() => resolve([String(calls)]), 5000));
      },
      poll: { intervalMs: 3000 },
    },
  });

  live.subscribe("s1", "errors", []);
  vi.advanceTimersByTime(5000);
  await flush();
  vi.advanceTimersByTime(4999);
  await flush();
  assert.equal(calls, 1);

  vi.advanceTimersByTime(1);
  await flush();
  live.unsubscribeAll();
  assert.equal(calls, 2);
});

test("enabled が false を返す購読は、最初の 1 回だけ読む", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let calls = 0;
  const { live } = createLive({
    "usage:planUsages": {
      load: () => {
        calls += 1;
        return [];
      },
      poll: { intervalMs: 3000, enabled: () => false },
    },
  });

  live.subscribe("s1", "usage:planUsages", []);
  vi.advanceTimersByTime(9000);
  await flush();

  assert.equal(calls, 1);
});

test("同じ topic・params の購読は、変わったときの読み直しを 1 回にまとめる", async () => {
  let calls = 0;
  const { live, sent } = createLive({
    errors: {
      load: () => {
        calls += 1;
        return [String(calls)];
      },
    },
  });

  live.subscribe("s1", "errors", []);
  live.subscribe("s2", "errors", []);
  await flush();
  calls = 10;
  void live.invalidate("errors");
  await flush();
  live.unsubscribeAll();

  assert.equal(calls, 11);
  assert.deepEqual(sent.slice(-2), [
    ["s1", ["11"]],
    ["s2", ["11"]],
  ]);
});

test("attach は購読する人がいる間だけ準備し、変わったと知らせると読み直す", async () => {
  let value = "a";
  const events: string[] = [];
  let notify = () => {};
  const { live, sent } = createLive({
    bookmarks: {
      load: (worktreeId) => ({ ok: true, data: [{ worktreeId, value }] }),
      attach: ([worktreeId], invalidate) => {
        events.push(`attach ${worktreeId}`);
        notify = invalidate;
        return () => events.push(`detach ${worktreeId}`);
      },
    },
  });

  live.subscribe("s1", "bookmarks", ["w1"]);
  live.subscribe("s2", "bookmarks", ["w1"]);
  await flush();
  value = "b";
  notify();
  await flush();
  live.unsubscribe("s1");
  live.unsubscribe("s2");

  assert.deepEqual(events, ["attach w1", "detach w1"]);
  assert.deepEqual(sentValues(sent).at(-1), { ok: true, data: [{ worktreeId: "w1", value: "b" }] });
});

test("invalidate は読み直した値を送ってから解決する", async () => {
  let value = 1;
  const { live, sent } = createLive({ errors: { load: async () => [String(value)] } });

  live.subscribe("s1", "errors", []);
  await flush();
  value = 2;
  await live.invalidate("errors");

  assert.deepEqual(sentValues(sent), [["1"], ["2"]]);
});

test("invalidate は、待っている間に始まった読み直しの値を送ってから解決する", async () => {
  let value = 1;
  const { live, sent } = createLive({ errors: { load: async () => [String(value)] } });

  live.subscribe("s1", "errors", []);
  await flush();
  value = 2;
  const first = live.invalidate("errors");
  value = 3;
  void live.invalidate("errors");
  await first;

  assert.deepEqual(sentValues(sent), [["1"], ["3"]]);
});

test("契約に合わない params での購読は受け付けない", () => {
  const { live, sent } = createLive({ "review:gitState": { load: () => ({}) } });

  assert.throws(() => live.subscribe("s1", "review:gitState", [1]), /Invalid arguments/);
  assert.deepEqual(sent, []);
});
