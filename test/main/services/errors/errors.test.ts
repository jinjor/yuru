import assert from "node:assert/strict";
import { test, vi, type TestContext } from "vitest";

import { Errors } from "../../../../src/main/services/errors/errors.ts";
import type { AppErrorNotice } from "../../../../src/shared/errors.ts";

function createErrors() {
  return new Errors({ onNoticesChanged: () => {} });
}

function silenceConsole(t: TestContext) {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
}

test("recordAppError は severity error / count 1 の notice を先頭に積む", (t) => {
  silenceConsole(t);
  const errors = createErrors();

  errors.recordAppError({ code: "unknown", message: "first" });
  errors.recordAppError({ code: "unknown", message: "second", detail: "d" });

  const notices = errors.listErrorNotices();
  assert.equal(notices.length, 2);
  assert.equal(notices[0].message, "second");
  assert.equal(notices[0].detail, "d");
  assert.equal(notices[0].severity, "error");
  assert.equal(notices[0].count, 1);
});

test("連続する同一内容は 1 行にまとめて count と timestamp を更新する", (t) => {
  silenceConsole(t);
  const errors = createErrors();

  const first = errors.recordAppError({ code: "git_failed", message: "same", detail: "x" });
  const merged = errors.recordAppError({ code: "git_failed", message: "same", detail: "x" });

  const notices = errors.listErrorNotices();
  assert.equal(notices.length, 1);
  assert.equal(notices[0].count, 2);
  assert.equal(merged.id, first.id);
  assert.ok(merged.timestamp >= first.timestamp);
});

test("間に別のエラーが挟まったらまとめない", (t) => {
  silenceConsole(t);
  const errors = createErrors();

  errors.recordAppError({ code: "unknown", message: "a" });
  errors.recordAppError({ code: "unknown", message: "b" });
  errors.recordAppError({ code: "unknown", message: "a" });

  const notices = errors.listErrorNotices();
  assert.equal(notices.length, 3);
  assert.equal(notices[0].count, 1);
});

test("severity や detail が違えばまとめない", (t) => {
  silenceConsole(t);
  const errors = createErrors();

  errors.recordAppError({ code: "unknown", message: "same" });
  errors.recordAppWarning({ code: "unknown", message: "same" });
  errors.recordAppWarning({ code: "unknown", message: "same", detail: "d" });

  const notices = errors.listErrorNotices();
  assert.equal(notices.length, 3);
  assert.equal(notices[0].severity, "warning");
  assert.equal(notices[0].detail, "d");
});

test("保持数は 25 行まで", (t) => {
  silenceConsole(t);
  const errors = createErrors();

  for (let i = 0; i < 30; i++) {
    errors.recordAppError({ code: "unknown", message: `message ${i}` });
  }

  const notices = errors.listErrorNotices();
  assert.equal(notices.length, 25);
  assert.equal(notices[0].message, "message 29");
});

test("dismiss は id の行だけ消し、clear は全部消す", (t) => {
  silenceConsole(t);
  const errors = createErrors();

  const target = errors.recordAppError({ code: "unknown", message: "a" });
  errors.recordAppError({ code: "unknown", message: "b" });

  assert.equal(errors.dismissErrorNotice(target.id), true);
  assert.equal(errors.dismissErrorNotice(target.id), false);
  assert.deepEqual(
    errors.listErrorNotices().map((notice) => notice.message),
    ["b"],
  );

  assert.equal(errors.clearErrorNotices(), true);
  assert.equal(errors.listErrorNotices().length, 0);
  assert.equal(errors.clearErrorNotices(), false);
});

test("記録・削除・全消去のたびに、変わったことを知らせる", (t) => {
  silenceConsole(t);
  const received: AppErrorNotice[][] = [];
  const errors = new Errors({
    onNoticesChanged: () => {
      received.push(errors.listErrorNotices());
    },
  });

  const notice = errors.recordAppError({ code: "unknown", message: "a" });
  errors.recordAppError({ code: "unknown", message: "a" });
  errors.dismissErrorNotice(notice.id);

  assert.equal(received.length, 3);
  assert.equal(received[0].length, 1);
  assert.equal(received[1][0].count, 2);
  assert.equal(received[2].length, 0);
});
