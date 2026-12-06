import assert from "node:assert/strict";
import { test, vi } from "vitest";

import {
  denyBrowserPermissions,
  filterRequests,
} from "../../../../src/main/infra/electron/session.ts";

vi.mock("electron", () => ({
  session: {
    defaultSession: {
      webRequest: { onBeforeRequest: vi.fn() },
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    },
  },
}));

test("リクエストの判定は 2 回目を例外にして、前の判定を消さない", () => {
  filterRequests(() => false);

  assert.throws(() => filterRequests(() => true));
});

test("権限の判定は 2 回目を例外にして、前の判定を消さない", () => {
  denyBrowserPermissions();

  assert.throws(() => denyBrowserPermissions());
});
