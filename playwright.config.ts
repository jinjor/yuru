import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "playwright/test";
import { REAL_PROVIDER_E2E_FILES } from "./test/e2e/exec-count";

// メインとワーカーで同じ一時ディレクトリを共有し、E2E 中の外部コマンド実行数と React 再描画数を集計する。
process.env.YURU_E2E_EXEC_LOG_DIR ??= path.join(
  os.tmpdir(),
  `yuru-e2e-exec-${process.pid}-${crypto.randomUUID()}`,
);
process.env.YURU_E2E_RENDER_LOG_DIR ??= path.join(
  os.tmpdir(),
  `yuru-e2e-render-${process.pid}-${crypto.randomUUID()}`,
);

export default defineConfig({
  testDir: "./test/e2e",
  testMatch: /.*\.test\.ts/,
  ...(process.env.YURU_E2E_LOCAL_ONLY === "1" ? { testIgnore: [...REAL_PROVIDER_E2E_FILES] } : {}),
  timeout: 30_000,
  expect: {
    timeout: 5_000,
  },
  // 1 回目で落ちても、やり直して通れば失敗にしない。実装中に flaky で赤くなると、
  // 変更と無関係かどうかの切り分けに時間を取られるため。retry で通ったテストは
  // レポートに flaky として残るので、その件数を見て別途 flaky を潰す。
  retries: 1,
  fullyParallel: false,
  workers: 1,
  reporter: [
    ["list"],
    ["./test/e2e/exec-count-reporter.ts"],
    ["./test/e2e/render-count-reporter.ts"],
  ],
});
