import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { Live, type ChannelSource } from "../../../src/main/infra/live.ts";
import { channels } from "../../../src/shared/ipc.ts";

// Live は channel の値の中身を見ないので、テストでは引数と値の型を問わない channel として扱う。
// 引数は Yuru の契約で確かめる。
type TestChannels = Record<string, { params: unknown[]; value: unknown }>;
type TestSources = Record<string, ChannelSource<TestChannels[string]>>;

function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

// テストで購読する channel の分だけ読み方を渡す。購読しない channel は読まれない。
function createLive(sources: TestSources, { refreshOnReturn = true } = {}) {
  const sent: [string, unknown][] = [];
  const failed: string[] = [];
  const errors: unknown[] = [];
  const live = new Live<TestChannels>(
    channels,
    sources,
    (subscriptionId, update) => {
      if (update.kind === "value") {
        sent.push([subscriptionId, update.value]);
      } else {
        failed.push(subscriptionId);
      }
    },
    { refreshOnReturn },
    {
      recordError: (error) => errors.push(error),
      recordWarning: () => {},
    },
  );
  return { live, sent, failed, errors };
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
  vi.advanceTimersByTime(1000);
  live.updateWindow({ focused: true });
  await flush();
  live.unsubscribeAll();
  assert.deepEqual(sentValues(sent), [["1"], ["2"]]);
});

test("読み込み直後にフォーカスが戻っても、すぐには読み直さない", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let calls = 0;
  const { live } = createLive({
    errors: {
      load: () => {
        calls += 1;
        return [String(calls)];
      },
      poll: { intervalMs: 3000 },
    },
  });

  live.subscribe("s1", "errors", []);
  await flush();
  assert.equal(calls, 1);

  live.updateWindow({ focused: false });
  vi.advanceTimersByTime(500);
  live.updateWindow({ focused: true });
  await flush();
  assert.equal(calls, 1);

  vi.advanceTimersByTime(2500);
  await flush();
  live.unsubscribeAll();
  assert.equal(calls, 2);
});

test("読み込み中にフォーカスが戻っても、重ねて読み直さない", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let calls = 0;
  let resolveLoad!: (value: string[]) => void;
  const { live } = createLive({
    errors: {
      load: () => {
        calls += 1;
        return new Promise((resolve) => {
          resolveLoad = resolve;
        });
      },
      poll: { intervalMs: 3000 },
    },
  });

  live.subscribe("s1", "errors", []);
  assert.equal(calls, 1);

  live.updateWindow({ focused: false });
  vi.advanceTimersByTime(2000);
  live.updateWindow({ focused: true });
  await flush();
  assert.equal(calls, 1);

  resolveLoad(["1"]);
  await flush();
  live.unsubscribeAll();
  assert.equal(calls, 1);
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

test("スリープ等で読み込みの経過時間が極端に長くなっても、待ち時間は上限で頭打ちになる", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  t.onTestFinished(() => {
    vi.useRealTimers();
  });
  let calls = 0;
  let resolveLoad!: (value: string[]) => void;
  const { live } = createLive({
    errors: {
      load: () => {
        calls += 1;
        return new Promise((resolve) => {
          resolveLoad = resolve;
        });
      },
      poll: { intervalMs: 3000 },
    },
  });

  live.subscribe("s1", "errors", []);
  vi.advanceTimersByTime(3_600_000);
  resolveLoad(["1"]);
  await flush();
  assert.equal(calls, 1);

  vi.advanceTimersByTime(29_999);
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
    "planUsage:providers": {
      load: () => {
        calls += 1;
        return [];
      },
      poll: { intervalMs: 3000, isEnabled: () => false },
    },
  });

  live.subscribe("s1", "planUsage:providers", []);
  vi.advanceTimersByTime(9000);
  await flush();

  assert.equal(calls, 1);
});

test("同じ channel・params の購読は、変わったときの読み直しを 1 回にまとめる", async () => {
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

test("既存の購読中フィードに 2 人目が合流したときは load を再実行せず最新の値を送る", async () => {
  let calls = 0;
  const { live, sent } = createLive({
    errors: {
      load: () => {
        calls += 1;
        return [`v${calls}`];
      },
    },
  });

  live.subscribe("s1", "errors", []);
  await flush();
  assert.equal(calls, 1);

  live.subscribe("s2", "errors", []);
  await flush();
  live.unsubscribeAll();

  assert.equal(calls, 1);
  assert.deepEqual(sent, [
    ["s1", ["v1"]],
    ["s2", ["v1"]],
  ]);
});

test("attach は購読する人がいる間だけ準備し、変わったと知らせると読み直す", async () => {
  let value = "a";
  const events: string[] = [];
  let notify = () => {};
  const { live, sent } = createLive({
    bookmarks: {
      load: (worktreeId) => [{ worktreeId, value }],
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
  assert.deepEqual(sentValues(sent).at(-1), [{ worktreeId: "w1", value: "b" }]);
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

  assert.deepEqual(sentValues(sent), [["1"], ["2"], ["3"]]);
});

test("契約に合わない params での購読は受け付けない", () => {
  const { live, sent } = createLive({ "changes:gitState": { load: () => ({}) } });

  assert.throws(() => live.subscribe("s1", "changes:gitState", [1]), /Invalid arguments/);
  assert.deepEqual(sent, []);
});

test("読み込みが失敗したら記録して failed を送り、同じ値へ回復したら送り直す", async () => {
  let shouldFail = false;
  const { live, sent, failed, errors } = createLive({
    errors: {
      load: () => {
        if (shouldFail) {
          throw new Error("boom");
        }
        return ["a"];
      },
    },
  });

  live.subscribe("s1", "errors", []);
  await flush();
  assert.deepEqual(sentValues(sent), [["a"]]);
  assert.deepEqual(failed, []);

  // 連続して失敗しても failed の通知は 1 回だけ。
  shouldFail = true;
  await live.invalidate("errors");
  await live.invalidate("errors");
  assert.deepEqual(failed, ["s1"]);
  assert.equal(errors.length, 2);

  // 失敗前と同じ値 ["a"] に回復したときも、failed を解除するため送り直す。
  shouldFail = false;
  await live.invalidate("errors");
  assert.deepEqual(sentValues(sent), [["a"], ["a"]]);
});

test("読み込みが終わる前に更新通知が重なり続けても、飢餓せず届き、実行中の通知は 1 回にまとまる", async () => {
  let active = 0;
  let maxActive = 0;
  let calls = 0;
  let resolveCurrent: (value: unknown[]) => void = () => {};
  let notify = () => {};
  const { live, sent } = createLive({
    bookmarks: {
      load: () => {
        calls += 1;
        active += 1;
        maxActive = Math.max(maxActive, active);
        return new Promise((resolve) => {
          resolveCurrent = (value) => {
            active -= 1;
            resolve(value);
          };
        });
      },
      attach: (_params, invalidate) => {
        notify = invalidate;
        return () => {};
      },
    },
  });

  live.subscribe("s1", "bookmarks", ["w1"]);
  for (let i = 1; i <= 10; i += 1) {
    assert.equal(calls, i);
    // 読み込み完了の直前に次の更新通知が何度来ても、並列開始せず完了後の 1 回にまとまる。
    notify();
    notify();
    resolveCurrent([`v${i}`]);
    await flush();
  }
  // 最後の予約分も完了させて閉じる。
  resolveCurrent(["v11"]);
  await flush();
  live.unsubscribeAll();

  assert.equal(maxActive, 1);
  assert.equal(calls, 11);
  assert.deepEqual(
    sentValues(sent),
    Array.from({ length: 11 }, (_, index) => [`v${index + 1}`]),
  );
});

test("読み込みが失敗しても、実行中に届いた次の読み直しが成功すれば回復する", async () => {
  let rejectFirst!: (error: Error) => void;
  let calls = 0;
  const { live, sent, failed } = createLive({
    errors: {
      load: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise((_, reject) => {
            rejectFirst = reject;
          });
        }
        return Promise.resolve(["ok"]);
      },
    },
  });

  live.subscribe("s1", "errors", []);
  const pendingInvalidate = live.invalidate("errors");
  rejectFirst(new Error("stale"));
  await pendingInvalidate;

  assert.deepEqual(failed, ["s1"]);
  assert.deepEqual(sentValues(sent), [["ok"]]);
});

test("attach が失敗したチャンネルを残さず、再購読時に attach と load をやり直せる", async () => {
  let attachCalls = 0;
  let loadCalls = 0;
  let shouldFailAttach = true;
  const { live, sent } = createLive({
    bookmarks: {
      load: () => {
        loadCalls += 1;
        return [`ok-${loadCalls}`];
      },
      attach: () => {
        attachCalls += 1;
        if (shouldFailAttach) {
          throw new Error("EMFILE");
        }
        return () => {};
      },
    },
  });

  assert.throws(() => live.subscribe("s1", "bookmarks", ["w1"]), /EMFILE/);
  await flush();
  assert.equal(attachCalls, 1);
  assert.equal(loadCalls, 0);

  shouldFailAttach = false;
  live.subscribe("s2", "bookmarks", ["w1"]);
  await flush();
  live.unsubscribeAll();

  assert.equal(attachCalls, 2);
  assert.equal(loadCalls, 1);
  assert.deepEqual(sentValues(sent), [["ok-1"]]);
});
