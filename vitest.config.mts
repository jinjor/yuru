import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vitest/config";

// 単体テスト。renderer の build 用の vite.config.mts (root が src/renderer) は使わない。
export default defineConfig({
  test: {
    // vi.spyOn で差し替えたものを、テストごとに元へ戻す。
    restoreMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["test/**/*.test.mjs"],
          exclude: ["test/**/*.browser.test.mjs"],
          setupFiles: ["./scripts/test-setup.mjs"],
        },
      },
      // 実際のレイアウトとポインタの動きが要るものは、本物の Chromium の中で動かす。
      {
        extends: true,
        test: {
          name: "browser",
          include: ["test/**/*.browser.test.mjs"],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            instances: [{ browser: "chromium" }],
          },
        },
      },
    ],
  },
});
