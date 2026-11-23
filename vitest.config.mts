import { defineConfig } from "vitest/config";

// 単体テスト。renderer の build 用の vite.config.mts (root が src/renderer) は使わない。
export default defineConfig({
  test: {
    include: ["test/**/*.test.mjs"],
    setupFiles: ["./scripts/test-setup.mjs"],
    // vi.spyOn で差し替えたものを、テストごとに元へ戻す。
    restoreMocks: true,
  },
});
