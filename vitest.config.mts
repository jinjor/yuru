import { playwright } from "@vitest/browser-playwright";
import { configDefaults, defineConfig } from "vitest/config";

// E2E (test/e2e) は Playwright が動かす。
const notUnitTests = [...configDefaults.exclude, "test/e2e/**"];

// 単体テスト。renderer の build 用の vite.config.mts (root が src/renderer) は使わない。
export default defineConfig({
  test: {
    // vi.spyOn で差し替えたものと、vi.stubEnv で差し替えた環境変数を、テストごとに元へ戻す。
    restoreMocks: true,
    unstubEnvs: true,
    projects: [
      {
        extends: true,
        test: {
          name: "node",
          include: ["test/**/*.test.ts"],
          exclude: [...notUnitTests, "test/**/*.browser.test.ts"],
          setupFiles: ["./scripts/test-setup.mjs"],
          // 流すテストを、流すたびに型検査もする。消したファイルの import もここで落ちる。
          // 流していないテストや src の型エラーは、ここでは報告しない (src は build の tsc が見る)。
          typecheck: {
            enabled: true,
            ignoreSourceErrors: true,
            include: ["test/**/*.test.ts"],
            exclude: [...notUnitTests, "test/**/*.browser.test.ts"],
            tsconfig: "tsconfig.test.json",
          },
        },
      },
      // 実際のレイアウトとポインタの動きが要るものは、本物の Chromium の中で動かす。
      {
        extends: true,
        test: {
          name: "browser",
          include: ["test/**/*.browser.test.ts"],
          exclude: notUnitTests,
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            instances: [{ browser: "chromium" }],
          },
          typecheck: {
            enabled: true,
            ignoreSourceErrors: true,
            include: ["test/**/*.browser.test.ts"],
            exclude: notUnitTests,
            tsconfig: "tsconfig.test.json",
          },
        },
      },
    ],
  },
});
