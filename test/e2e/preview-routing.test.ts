import { expect, test, type ElectronApplication } from "playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import {
  closeYuru,
  codePanel,
  createCommittedRepo,
  createE2eContext,
  expectPreviewPath,
  launchWindow,
  openTopicTerminal,
  registerRepo,
} from "./helpers";
import { makePdf } from "./pdf-fixture";

test("画像・音声・PDF はテキスト差分 API を呼ばずに表示する", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context);
    await writeFile(
      path.join(repoDir, "picture.png"),
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    await writeFile(path.join(repoDir, "document.pdf"), makePdf(1));
    // 8 kHz / 8 bit / mono、1 秒の無音。
    const wav = Buffer.alloc(44 + 8000, 128);
    wav.write("RIFF", 0);
    wav.writeUInt32LE(wav.length - 8, 4);
    wav.write("WAVEfmt ", 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(8000, 24);
    wav.writeUInt32LE(8000, 28);
    wav.writeUInt16LE(1, 32);
    wav.writeUInt16LE(8, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(8000, 40);
    await writeFile(path.join(repoDir, "sound.wav"), wav);
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);
    // テキスト差分が届かない状態でも各プレビューが表示されることを確認する。テキスト差分の
    // 購読は main に渡さずに記録する。ipcMain は登録済みの処理を返さないので、内部の表から取る。
    await app.evaluate(({ ipcMain }) => {
      const calls: string[] = [];
      (globalThis as { __textDiffRequests?: string[] }).__textDiffRequests = calls;
      const handlers = (
        ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> }
      )._invokeHandlers;
      const subscribe = handlers.get("live:subscribe");
      if (!subscribe) {
        throw new Error("live:subscribe is not registered");
      }
      ipcMain.removeHandler("live:subscribe");
      ipcMain.handle("live:subscribe", (event, subscriptionId, channel, params) => {
        if (channel === "preview:diffDocument") {
          calls.push((params as string[])[1]);
          return;
        }
        return subscribe(event, subscriptionId, channel, params);
      });
    });
    await window.getByRole("tab", { name: "Files", exact: true }).click();
    // 画像は 1px なので、img ではなく画像の枠が出ていることを見る。
    for (const [file, shown] of [
      ["picture.png", () => codePanel(window).getByRole("figure").filter({ hasText: "1 × 1" })],
      ["sound.wav", () => codePanel(window).locator("audio")],
      ["document.pdf", () => codePanel(window).locator("iframe")],
    ] as const) {
      await window.getByRole("treeitem", { name: file, exact: true }).click();
      await expectPreviewPath(window, file);
      await expect(shown()).toBeVisible();
      if (file === "picture.png") {
        await expect
          .poll(() =>
            codePanel(window)
              .locator("img")
              .evaluate((image) => (image as HTMLImageElement).naturalWidth),
          )
          .toBe(1);
      }
      await expect(
        window.getByRole("button", { name: "Binary files cannot be edited" }),
      ).toBeDisabled();
      await expect(codePanel(window).getByText(/^[+-]\d+$/)).toHaveCount(0);
      await window.getByRole("button", { name: "View", exact: true }).click();
      await expect(
        codePanel(window).getByText("Binary preview is not available", { exact: true }),
      ).toBeVisible();
      await window.getByRole("button", { name: "Preview", exact: true }).click();
      await expect(shown()).toBeVisible();
    }
    expect(
      await app.evaluate(
        () => (globalThis as { __textDiffRequests?: string[] }).__textDiffRequests,
      ),
    ).toEqual([]);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

test("SVG は画像プレビューとテキストの閲覧・編集を切り替えられる", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const svg = (color: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="${color}"/></svg>\n`;
    const repoDir = await createCommittedRepo(context, { "icon.svg": svg("red") });
    await writeFile(path.join(repoDir, "icon.svg"), svg("blue"));
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);
    await window.getByRole("option", { name: "icon.svg" }).click();
    await expectPreviewPath(window, "icon.svg");
    await expect(codePanel(window).locator("img")).toHaveCount(2);
    await expect(codePanel(window).getByText("+1-1", { exact: true })).toBeVisible();
    await window.getByRole("button", { name: "View", exact: true }).click();
    await expect(window.getByRole("insertion")).toContainText('fill="blue"');
    await expect(window.getByRole("deletion")).toContainText('fill="red"');
    await window.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(window.locator(".cm-content")).toContainText('fill="blue"');
    await window.getByRole("button", { name: "Preview", exact: true }).click();
    await expect(codePanel(window).locator("img")).toHaveCount(2);
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});
