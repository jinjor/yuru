import { expect, test, type ElectronApplication, type Locator, type Page } from "playwright/test";
import {
  closeYuru,
  createCommittedRepo,
  createE2eContext,
  launchWindow,
  openTopicTerminal,
  registerRepo,
  visibleWorktreeView,
  writeFiles,
} from "./helpers";

test("Files のファイルとディレクトリ、Changes のファイルを Terminal にドロップすると相対パスを貼り付ける", async () => {
  const context = await createE2eContext();
  let app: ElectronApplication | null = null;
  try {
    const repoDir = await createCommittedRepo(context, {
      "docs/guide.md": "# Guide\n",
      "src/changed.ts": "export const value = 1;\n",
    });
    await writeFiles(repoDir, {
      "src/changed.ts": "export const value = 2;\n",
    });
    await registerRepo(context, repoDir);
    const launched = await launchWindow(context);
    app = launched.app;
    const window = launched.window;
    await openTopicTerminal(window);

    const sessionView = visibleWorktreeView(window);
    // 落とした先は xterm の要素。drop はその外側の Yuru の要素が受け取る。
    const terminal = sessionView.locator(".xterm");

    const changedFile = sessionView.getByRole("option", { name: "changed.ts" });
    await expect(changedFile).toHaveAttribute("draggable", "true", { timeout: 10_000 });
    await expectDroppedRelativePath(window, changedFile, terminal, "src/changed.ts");
    await expect(terminal).toContainText("DROPPED=<src/changed.ts>");

    await sessionView.getByRole("tab", { name: "Files", exact: true }).click();
    const docsDirectory = sessionView.getByRole("treeitem", { name: "docs", exact: true });
    await expect(docsDirectory).toHaveAttribute("draggable", "true");
    await expectDroppedRelativePath(window, docsDirectory, terminal, "docs");
    await docsDirectory.click();
    const guideFile = sessionView.getByRole("treeitem", { name: "guide.md", exact: true });
    await expect(guideFile).toHaveAttribute("draggable", "true");
    await expectDroppedRelativePath(window, guideFile, terminal, "docs/guide.md");
    await expect(terminal).toContainText("DROPPED=<docs/guide.md>");
  } finally {
    await closeYuru(app);
    await context.cleanup();
  }
});

async function expectDroppedRelativePath(
  window: Page,
  source: Locator,
  terminal: Locator,
  relativePath: string,
): Promise<void> {
  await terminal.click();
  await window.keyboard.type("printf 'DROPPED=<%s>\\n' ");
  await source.dragTo(terminal);
  await window.keyboard.press("Enter");
  await expect(terminal).toContainText(`DROPPED=<${relativePath}>`, {
    timeout: 10_000,
  });
}
