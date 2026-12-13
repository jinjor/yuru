import { expect, test } from "playwright/test";
import type { YuruBridge } from "../../src/shared/ipc";
import { closeYuru, createE2eContext, errorLog, errorsRow, launchYuru } from "./helpers";

declare global {
  interface Window {
    yuru: YuruBridge;
  }
}

test("エラーログ: 導線から一覧を開け、報告されたエラーが連続まとめ付きで表示される", async () => {
  const context = await createE2eContext();
  const app = await launchYuru(context);
  try {
    const window = await app.firstWindow();

    // 0 件でも常設の導線から開けて、空表示になる
    await errorsRow(window).click();
    await expect(errorLog(window).getByText("No errors", { exact: true })).toHaveText("No errors");
    await window.keyboard.press("Escape");
    await expect(errorLog(window)).toHaveCount(0);

    // renderer からの報告が error center を経由してバッジに反映される
    await window.evaluate(() => {
      window.yuru.send("errors:reportRenderer", "e2e error", "detail text");
    });
    await expect(errorsRow(window).getByLabel(/ errors$/)).toHaveText("1");

    // 連続する同一内容は 1 行にまとまり、count pill になる
    await window.evaluate(() => {
      window.yuru.send("errors:reportRenderer", "e2e error", "detail text");
    });
    await errorsRow(window).click();
    await expect(errorLog(window).getByRole("listitem")).toHaveCount(1);
    await expect(errorLog(window).getByText("2", { exact: true })).toBeVisible();
    await expect(errorLog(window).getByText("e2e error", { exact: true })).toBeVisible();
    await expect(errorLog(window).getByText("detail text", { exact: true })).toBeVisible();

    // Clear all で一覧もバッジも空になる
    await errorLog(window).getByRole("button", { name: "Clear all" }).click();
    await expect(errorLog(window).getByText("No errors", { exact: true })).toBeVisible();
    await expect(errorsRow(window)).toHaveText("Errors");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
