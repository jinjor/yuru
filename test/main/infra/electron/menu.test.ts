import assert from "node:assert/strict";
import { test, vi } from "vitest";

import { setApplicationMenu } from "../../../../src/main/infra/electron/menu.ts";

vi.mock("electron", () => ({
  Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
}));

test("アプリのメニューは 2 回目を例外にして、前のメニューを置き換えない", () => {
  setApplicationMenu([{ kind: "role", role: "quit" }]);

  assert.throws(() => setApplicationMenu([{ kind: "role", role: "quit" }]));
});
